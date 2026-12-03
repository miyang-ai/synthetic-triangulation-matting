(function installChromaCore(root) {
  'use strict'

  /**
   * 배경: 미리보기와 원본 내보내기가 서로 다른 계산식을 쓰면 화면에서 합격한 가장자리가
   * 다운로드 파일에서 달라져요.
   * 설계 의도: DOM에 의존하지 않는 한 개의 팩터리가 모든 화소 알고리즘을 소유하고,
   * 같은 팩터리 소스를 Worker에도 주입해 두 경로를 완전히 일치시켜요.
   * 핵심 제약: 팩터리 본문은 문자열로 직렬화되므로 바깥 스코프의 값에 의존하면 안 돼요.
   */
  function createChromaCore() {
    const MODES = ['green', 'magenta', 'blue']
    const AUTO_MAX_KEYS = 8
    const MAX_KEYS = 16
    const DEFAULT_OPTIONS = Object.freeze({
      mode: 'auto',
      tolerance: 64,
      softness: 45,
      shrink: 8,
      despill: 72,
      residualAlpha: 0,
      protectInterior: true,
      trustAlpha: 0.8,
      maxKeys: AUTO_MAX_KEYS,
      // 2026-09-02 사용자 실측: 같은 실그림에서 판을 끄면 잔류 막이 줄고 켜면 유령이 늘어요.
      // 기본 원클릭은 키 목록 경로를 쓰고, 판은 사람이 켠 뒤에만 개입해요.
      backgroundPlate: false,
    })

    /**
     * 배경: 화소 계산은 사용자 슬라이더와 부동소수점 오차 때문에 범위를 자주 벗어나요.
     * 설계 의도: 모든 경계 처리를 한 함수로 모아 알파와 색 채널의 포화 규칙을 동일하게 유지해요.
     * 핵심 제약: min과 max의 순서는 호출자가 보장해야 해요.
     */
    function clamp(value, min, max) {
      return Math.min(max, Math.max(min, value))
    }

    /**
     * 배경: 선형 문턱은 머리카락 전이부에 눈에 띄는 띠를 만들어요.
     * 설계 의도: 양 끝 기울기가 0인 Hermite 곡선으로 알파 전이를 매끈하게 만들어요.
     * 핵심 제약: edge0과 edge1이 같을 때 나눗셈하지 않고 이진 판정을 반환해요.
     */
    function smoothstep(edge0, edge1, value) {
      if (edge0 === edge1) return value < edge0 ? 0 : 1
      const t = clamp((value - edge0) / (edge1 - edge0), 0, 1)
      return t * t * (3 - 2 * t)
    }

    /**
     * 배경: 모서리에 인물이나 압축 노이즈가 섞이면 평균값이 키 색에서 크게 끌려가요.
     * 설계 의도: 정렬된 표본의 분위수로 이상치에 둔감한 대표값을 구해요.
     * 핵심 제약: 입력 배열을 제자리 정렬하므로 호출자는 재사용할 배열을 넘기면 안 돼요.
     */
    function quantile(values, fraction) {
      if (values.length === 0) return 0
      values.sort((a, b) => a - b)
      const position = clamp(fraction, 0, 1) * (values.length - 1)
      const lower = Math.floor(position)
      const upper = Math.ceil(position)
      if (lower === upper) return values[lower]
      const mix = position - lower
      return values[lower] * (1 - mix) + values[upper] * mix
    }

    /**
     * 배경: 세 키 색은 서로 다른 채널 조합으로 순색 정도를 드러내요.
     * 설계 의도: 기존 제작 스크립트와 같은 차분식을 브라우저에서도 사용해 자동 판별과
     * 알파 복원의 의미를 맞춰요.
     * 핵심 제약: 반환값은 -1~1 정규화 값이며, 양수가 클수록 해당 키 색에 가까워요.
     */
    function scoreForMode(r, g, b, mode) {
      if (mode === 'green') return (g - Math.max(r, b)) / 255
      if (mode === 'blue') return (b - Math.max(r, g)) / 255
      if (mode === 'magenta') return (Math.min(r, b) - g) / 255
      return -1
    }

    /**
     * 배경: `scoreForMode` 의 max/min 은 군집·키 판별에는 강하지만 가법 혼합에서 선형이 아니에요.
     * 피부처럼 키 채널이 약한 전경은 `score(P)/score(B)` 가 β 를 과대평가해 Alpha 를 눌러요.
     * 설계 의도: 배경 판 반해만 선형 대립 채널을 써요. `G-0.5(R+B)` 는 `P=αF+(1-α)B` 에서
     * 피복률에 비례하므로 주입한 진리값과 같은 축에서 비교할 수 있어요.
     * 핵심 제약: 군집·키 승격은 기존 `scoreForMode` 를 유지해요. 전경이 스크린과 같은 색이면
     * 이 식도 투명과 물감을 갈라내지 못해요. 그건 단관측의 고유 한계예요.
     */
    function linearScreenScore(r, g, b, mode) {
      if (mode === 'green') return (g - 0.5 * (r + b)) / 255
      if (mode === 'blue') return (b - 0.5 * (r + g)) / 255
      if (mode === 'magenta') return (0.5 * (r + b) - g) / 255
      return -1
    }

    /**
     * 배경: RGB 절대 거리는 같은 녹색 배경의 밝은 면과 그림자를 서로 다른 색으로 오판해요.
     * 설계 의도: 밝기를 제거한 채널 비율을 비교해 동일 색상의 명암 변화를 배경으로 묶어요.
     * 핵심 제약: 거의 검은 화소는 색상 방향을 신뢰할 수 없어 최대 거리로 처리해요.
     */
    function chromaDistance(r, g, b, keyColor) {
      const sum = r + g + b
      const keySum = keyColor[0] + keyColor[1] + keyColor[2]
      if (sum < 4 || keySum < 4) return 1
      const dr = r / sum - keyColor[0] / keySum
      const dg = g / sum - keyColor[1] / keySum
      const db = b / sum - keyColor[2] / keySum
      return Math.sqrt(dr * dr + dg * dg + db * db)
    }

    /**
     * 배경: 사용자가 색상 입력기로 키 색을 바꾸면 자동 판별 결과를 그대로 쓸 수 없어요.
     * 설계 의도: 지정 색 자체에서 세 차분 점수를 비교해 가장 자연스러운 모드를 다시 고르도록 해요.
     * 핵심 제약: 회색처럼 세 모드가 모두 약한 색은 녹색을 기본값으로 반환하되 UI가 낮은
     * 신뢰도를 별도로 알려야 해요.
     */
    function modeFromColor(keyColor) {
      let bestMode = 'green'
      let bestScore = -Infinity
      for (const mode of MODES) {
        const score = scoreForMode(keyColor[0], keyColor[1], keyColor[2], mode)
        if (score > bestScore) {
          bestScore = score
          bestMode = mode
        }
      }
      return bestMode
    }

    /**
     * 배경: RGB 유클리드 거리는 클러스터 병합과 잔차 판단에 공통으로 필요해요.
     * 설계 의도: 채널 차이를 제곱합의 제곱근으로 구해 밝기와 색이 함께 벌어진 잡색을 잡아냅니다.
     * 핵심 제약: 입력은 길이 3의 숫자 배열이어야 해요.
     */
    function rgbDistance(left, right) {
      const dr = left[0] - right[0]
      const dg = left[1] - right[1]
      const db = left[2] - right[2]
      return Math.sqrt(dr * dr + dg * dg + db * db)
    }

    /**
     * 배경: AI 가 그린 스크린은 한 장의 중앙값으로 대표되지 않는 여러 잡색 덩어리를 가져요.
     * 설계 의도: 주색 중앙값에서 시작해 아직 설명되지 않은 조밀한 잔차를 반복해서 키로 올려
     * 고정 두 색으로 끝내지 않고 실제 스크린 잡색 폭에 맞춰요.
     * 핵심 제약: 같은 잔차색을 지지하는 표본이 8개보다 적으면 키로 올리지 않고 최대 8개에서 멈춰요.
     */
    function clusterKeyColors(points, mode, maxKeys) {
      const limit = clamp(Math.round(Number(maxKeys) || AUTO_MAX_KEYS), 1, AUTO_MAX_KEYS)
      if (points.length === 0) {
        return [{ color: [0, 255, 0], mode: mode || 'green', weight: 1 }]
      }

      /**
       * 배경: 초깃값을 랜덤으로 두면 같은 그림의 키가 실행마다 달라져요.
       * 설계 의도: 중앙값에서 시작해 잔차가 큰 점을 차례로 씨앗으로 삼아 결정론을 유지해요.
       * 핵심 제약: 빈 군집은 다음 반복에서 가장 먼 점으로 다시 채워요.
       */
      function medianPoint(group) {
        return [
          Math.round(quantile(group.map((point) => point[0]), 0.5)),
          Math.round(quantile(group.map((point) => point[1]), 0.5)),
          Math.round(quantile(group.map((point) => point[2]), 0.5)),
        ]
      }

      function nearestIndex(point, centroids) {
        let best = 0
        let bestDistance = Infinity
        for (let index = 0; index < centroids.length; index += 1) {
          const distance = rgbDistance(point, centroids[index])
          if (distance < bestDistance) {
            bestDistance = distance
            best = index
          }
        }
        return best
      }

      function refine(centroids, cloud) {
        let current = centroids.map((item) => item.slice())
        for (let iteration = 0; iteration < 10; iteration += 1) {
          const buckets = current.map(() => [])
          for (const point of cloud) {
            buckets[nearestIndex(point, current)].push(point)
          }
          const next = current.map((centroid, index) => (
            buckets[index].length > 0 ? medianPoint(buckets[index]) : centroid
          ))
          const moved = next.some((centroid, index) => rgbDistance(centroid, current[index]) > 0.5)
          current = next
          if (!moved) break
        }
        return current
      }

      function mergeClose(centroids) {
        const kept = []
        for (const centroid of centroids) {
          const twin = kept.find((item) => rgbDistance(item, centroid) < 18)
          if (!twin) kept.push(centroid)
        }
        return kept
      }

      /**
       * 배경: 모든 잔차의 중앙값은 서로 떨어진 두 잡색 사이의 실제로 존재하지 않는 색이 될 수 있어요.
       * 설계 의도: RGB 공간을 성긴 칸으로 묶고 각 칸 주변 30 거리의 지지점을 다시 모아 가장 조밀한 덩어리를 찾아요.
       * 핵심 제약: 결정론을 위해 같은 개수의 칸은 RGB 칸 키의 사전순으로 고르고 상위 128개만 대조해요.
       */
      function densestResidualGroup(group) {
        const bins = new Map()
        for (const point of group) {
          const key = point.map((channel) => Math.floor(channel / 24)).join(':')
          if (!bins.has(key)) bins.set(key, [])
          bins.get(key).push(point)
        }
        const ranked = Array.from(bins.entries())
          .sort((left, right) => right[1].length - left[1].length || left[0].localeCompare(right[0]))
          .slice(0, 128)
        let best = []
        for (const [, bin] of ranked) {
          const anchor = medianPoint(bin)
          const neighborhood = group.filter((point) => rgbDistance(point, anchor) <= 30)
          if (neighborhood.length > best.length) best = neighborhood
        }
        return best
      }

      const primary = medianPoint(points)
      const near = []
      const far = []
      for (const point of points) {
        if (rgbDistance(point, primary) >= 22) far.push(point)
        else near.push(point)
      }
      let work = points
      if (far.length >= 8 && near.length > far.length * 5) {
        const keepNear = Math.min(near.length, Math.max(160, far.length * 5))
        const step = Math.max(1, Math.floor(near.length / Math.max(1, keepNear)))
        work = []
        for (let index = 0; index < near.length; index += step) work.push(near[index])
        for (const point of far) work.push(point)
      }

      let centroids = [primary]
      for (let extra = 1; extra < limit; extra += 1) {
        const distances = work.map((point) => rgbDistance(point, centroids[nearestIndex(point, centroids)]))
        const tail = []
        const extreme = []
        for (let index = 0; index < work.length; index += 1) {
          if (distances[index] >= 22) tail.push(work[index])
          if (distances[index] >= 40) extreme.push(work[index])
        }
        const minimumSupport = 8
        if (tail.length < minimumSupport) break
        const preferred = extreme.length >= minimumSupport ? extreme : tail
        let supported = densestResidualGroup(preferred)
        if (supported.length < minimumSupport && preferred !== tail) {
          supported = densestResidualGroup(tail)
        }
        if (supported.length < minimumSupport) break
        const seed = medianPoint(supported)
        if (rgbDistance(seed, centroids[nearestIndex(seed, centroids)]) < 22) break
        const next = mergeClose(refine(centroids.concat([seed]), work))
        if (next.length <= centroids.length) break
        centroids = next
      }

      const buckets = centroids.map(() => [])
      for (const point of points) {
        buckets[nearestIndex(point, centroids)].push(point)
      }
      return centroids
        .map((centroid, index) => ({
          color: centroid,
          mode: mode || modeFromColor(centroid),
          weight: buckets[index].length / points.length,
        }))
        .filter((key) => key.weight * points.length >= 8 || centroids.length === 1)
        .sort((left, right) => right.weight - left.weight)
        .slice(0, limit)
    }

    /**
     * 배경: 수동 키와 자동 군집을 한 계약으로 맞춰야 미리보기와 Worker 가 같은 키 집합을 써요.
     * 설계 의도: 유효 RGB 만 남기고 모드가 강제되면 모든 키에 같은 차분식을 적용해요.
     * 핵심 제약: 빈 배열은 분석 결과로 되돌리며 수동 키 목록은 16개를 넘지 않아요.
     */
    function normalizeKeys(requested, forcedMode, analysis) {
      const source = Array.isArray(requested) && requested.length > 0
        ? requested
        : (analysis && analysis.keyColors) || []
      const keys = []
      for (const item of source) {
        if (!Array.isArray(item) || item.length < 3) continue
        const color = [
          Math.round(clamp(Number(item[0]), 0, 255)),
          Math.round(clamp(Number(item[1]), 0, 255)),
          Math.round(clamp(Number(item[2]), 0, 255)),
        ]
        const duplicate = keys.some((key) => rgbDistance(key.color, color) < 8)
        if (duplicate) continue
        keys.push({
          color,
          mode: forcedMode && forcedMode !== 'auto' ? forcedMode : modeFromColor(color),
        })
        if (keys.length >= MAX_KEYS) break
      }
      if (keys.length === 0 && analysis) {
        keys.push({
          color: analysis.keyColor.slice(),
          mode: forcedMode && forcedMode !== 'auto' ? forcedMode : analysis.mode,
        })
      }
      return keys
    }

    /**
     * 배경: 전체 테두리를 매 화소 읽으면 4K 분석 단계부터 불필요한 비용이 커져요.
     * 설계 의도: 외곽 3%를 균일 간격으로 표본화해 모서리 오염과 속도를 함께 관리해요.
     * 핵심 제약: 아주 작은 이미지에서도 최소 한 줄과 한 칸을 표본화해 빈 결과를 만들지 않아요.
     */
    function collectBorderSamples(data, width, height) {
      const samples = []
      const shortSide = Math.max(1, Math.min(width, height))
      const thickness = Math.max(1, Math.round(shortSide * 0.03))
      const stride = Math.max(1, Math.floor(shortSide / 320))

      /**
       * 배경: 네 변 순회가 모서리 화소를 중복 추가해도 중앙값에는 큰 영향이 없지만,
       * 투명 화소를 배경 표본으로 넣으면 색 판별이 무너져요.
       * 설계 의도: 유효 알파 화소만 RGB와 채도 정보로 축약해 저장해요.
       * 핵심 제약: 좌표는 호출 루프가 이미지 범위 안으로 제한해야 해요.
       */
      function addPixel(x, y) {
        const offset = (y * width + x) * 4
        if (data[offset + 3] < 128) return
        const r = data[offset]
        const g = data[offset + 1]
        const b = data[offset + 2]
        const maximum = Math.max(r, g, b)
        const minimum = Math.min(r, g, b)
        const saturation = maximum === 0 ? 0 : (maximum - minimum) / maximum
        samples.push({ r, g, b, saturation })
      }

      for (let y = 0; y < thickness; y += stride) {
        for (let x = 0; x < width; x += stride) {
          addPixel(x, y)
          addPixel(x, height - 1 - y)
        }
      }
      for (let x = 0; x < thickness; x += stride) {
        for (let y = 0; y < height; y += stride) {
          addPixel(x, y)
          addPixel(width - 1 - x, y)
        }
      }
      return samples
    }

    /**
     * 배경: 어두운 잡색도 같은 키 모드의 스크린이어야 하고, 피부나 검은 옷은 키가 되면 안 돼요.
     * 설계 의도: 해당 모드 점수가 양수이고 그 모드가 세 식 중 가장 강하며, 너무 어두운 화소는 제외해요.
     * 핵심 제약: 모드 판별용 강한 표본보다 문턱이 낮아 소수 꼬리가 군집에 들어갈 수 있어요.
     */
    function isScreenLike(sample, mode) {
      const score = scoreForMode(sample.r, sample.g, sample.b, mode)
      if (score < 0.05) return false
      if (sample.saturation < 0.16) return false
      if (Math.max(sample.r, sample.g, sample.b) < 48) return false
      return modeFromColor([sample.r, sample.g, sample.b]) === mode
    }

    /**
     * 배경: 잡색은 화면 가운데 패널 사이에서도 생기고 가장자리 3%만 보면 놓쳐요.
     * 설계 의도: 인셋 안쪽을 성긴 격자로 읽어 같은 모드의 스크린 화소만 군집에 보태요.
     * 핵심 제약: 모드가 정해진 뒤에만 호출하며 피부처럼 다른 모드가 이긴 화소는 넣지 않아요.
     */
    function collectInteriorScreenSamples(data, width, height, mode) {
      const samples = []
      const shortSide = Math.max(1, Math.min(width, height))
      const stride = Math.max(2, Math.floor(shortSide / 140))
      const inset = Math.max(1, Math.round(shortSide * 0.03))
      for (let y = inset; y < height - inset; y += stride) {
        for (let x = inset; x < width - inset; x += stride) {
          const offset = (y * width + x) * 4
          if (data[offset + 3] < 128) continue
          const r = data[offset]
          const g = data[offset + 1]
          const b = data[offset + 2]
          const maximum = Math.max(r, g, b)
          const minimum = Math.min(r, g, b)
          const saturation = maximum === 0 ? 0 : (maximum - minimum) / maximum
          const sample = { r, g, b, saturation }
          if (isScreenLike(sample, mode)) samples.push(sample)
        }
      }
      return samples
    }

    // 색도 거리가 이보다 가까운 두 키는 매칭식이 이미 같은 색으로 취급해요(PRD 十二 12.1)
    const KEY_CHROMA_MERGE_RADIUS = 0.05
    // 계측된 분리대: 12.1 표의 자기 잠식 키는 주 키의 0.01~0.04% 였고, 머리카락 틈의
    // 잔류 스크린 조각(2026-09-02 여자아이 사례)은 0.10~0.31% 였어요. 0.35% 는 후자까지
    // 지워 발색 잔류를 남겼으므로 두 실측 사이인 0.08% 로 내려요.
    const KEY_SUPPORT_RATIO = 0.0008
    const KEY_MIN_SUPPORT_CELLS = 16
    // 군집이 새 씨앗을 올리는 RGB 거리와 같아야 밝기만 다른 잔류 막이 남아요.
    const KEY_RGB_KEEP_DISTANCE = 22
    // 옅은 직물 혼합색은 면적이 있어도 키가 되면 그 천을 뚫어요.
    const KEY_PURITY_RATIO = 0.55

    /**
     * 배경: 자동 키의 대부분은 인물 가장자리의 혼합색에서 태어나고, 태어난 뒤 바로 그 가장자리를
     * 지워요. 계측하면 어두운 키의 지지 화소는 100% 가 경계에 붙어 있고 순수 스크린 안에는 거의
     * 없어요. 채집 구역과 작용 구역이 겹쳐 만들어진 자기 잠식 되먹임이에요(PRD 十二 12.1).
     * 설계 의도: 키마다 지지 화소가 실제로 어디에 있는지 세어 세 가지로 거르요. ① 경계에만 서 있고
     * 순수 스크린에 근거가 없는 키는 올리지 않아요. ② 주 키에 비해 지지가 미미한 키는 버려요.
     * ③ 매칭이 쓰는 색도 공간에서 겹치는 키는 하나로 합치고 가장 순수한 색을 대표로 남겨요.
     * 핵심 제약: 가장 순수한 키는 어떤 경우에도 남겨 배경 자체를 잃지 않아요. 판정은 다운샘플
     * 격자에서 해 4K 에서도 비용이 일정해요. 정답 Alpha 를 쓰지 않고 순수 스크린 마스크의 이웃
     * 관계만 봐요.
     */
    function refineAutoKeys(data, width, height, mode, keys) {
      const purity = (color) => Math.abs(scoreForMode(color[0], color[1], color[2], mode))
      const purest = keys.reduce(
        (best, key) => (purity(key.color) > purity(best.color) ? key : best),
        keys[0],
      )
      if (keys.length <= 1) return { keys, diagnostics: [] }
      const purestScore = Math.max(0.02, purity(purest.color))

      // 표본 수를 20만 근처로 고정해 4K 와 미리보기의 비용을 같게 만들어요
      const step = Math.max(1, Math.round(Math.sqrt((width * height) / 200000)))
      const gridWidth = Math.ceil(width / step)
      const gridHeight = Math.ceil(height / step)
      const cellCount = gridWidth * gridHeight
      const pure = new Uint8Array(cellCount)
      const present = new Uint8Array(cellCount)
      const cellColor = new Int16Array(cellCount * 3)

      for (let gy = 0; gy < gridHeight; gy += 1) {
        const y = Math.min(height - 1, gy * step)
        for (let gx = 0; gx < gridWidth; gx += 1) {
          const x = Math.min(width - 1, gx * step)
          const offset = (y * width + x) * 4
          if (data[offset + 3] < 128) continue
          const cell = gy * gridWidth + gx
          const r = data[offset]
          const g = data[offset + 1]
          const b = data[offset + 2]
          present[cell] = 1
          cellColor[cell * 3] = r
          cellColor[cell * 3 + 1] = g
          cellColor[cell * 3 + 2] = b
          if (
            chromaDistance(r, g, b, purest.color) <= 0.03
            && Math.abs(scoreForMode(r, g, b, mode)) >= purestScore * 0.8
          ) pure[cell] = 1
        }
      }

      const assign = new Int16Array(cellCount).fill(-1)
      for (let cell = 0; cell < cellCount; cell += 1) {
        if (!present[cell]) continue
        const r = cellColor[cell * 3]
        const g = cellColor[cell * 3 + 1]
        const b = cellColor[cell * 3 + 2]
        let best = -1
        let bestDistance = 22
        for (let slot = 0; slot < keys.length; slot += 1) {
          const distance = rgbDistance([r, g, b], keys[slot].color)
          if (distance < bestDistance) {
            bestDistance = distance
            best = slot
          }
        }
        assign[cell] = best
      }

      const stats = keys.map(() => ({ support: 0, cohesion: 0, inPure: 0 }))
      for (let gy = 0; gy < gridHeight; gy += 1) {
        for (let gx = 0; gx < gridWidth; gx += 1) {
          const cell = gy * gridWidth + gx
          const slot = assign[cell]
          if (slot < 0) continue
          stats[slot].support += 1
          if (pure[cell]) stats[slot].inPure += 1
          // 배경: 「인물 가장자리에서 태어난 키」와 「스크린의 또 다른 진짜 색」을 갈라야 해요.
          // 최순색 대조로는 두 번째 진짜 스크린색이 통째로 경계로 잡혀 오판해요.
          // 설계 의도: 같은 키에 속한 이웃 비율을 세요. 가장자리 혼합색은 한두 화소 리본이라
          // 같은 키 이웃이 거의 없고, 진짜 면적을 가진 색은 이웃이 자기 자신이에요.
          let same = 0
          let seen = 0
          for (let dy = -1; dy <= 1; dy += 1) {
            const ny = gy + dy
            if (ny < 0 || ny >= gridHeight) continue
            for (let dx = -1; dx <= 1; dx += 1) {
              if (dx === 0 && dy === 0) continue
              const nx = gx + dx
              if (nx < 0 || nx >= gridWidth) continue
              seen += 1
              if (assign[ny * gridWidth + nx] === slot) same += 1
            }
          }
          if (seen > 0) stats[slot].cohesion += same / seen
        }
      }

      const primarySupport = Math.max(1, ...stats.map((item) => item.support))
      const diagnostics = keys.map((key, slot) => ({
        color: key.color.slice(),
        support: stats[slot].support,
        cohesion: stats[slot].support === 0
          ? 0
          : stats[slot].cohesion / stats[slot].support,
        pureScreenRatio: stats[slot].support === 0
          ? 0
          : stats[slot].inPure / stats[slot].support,
        purity: Number(purity(key.color).toFixed(4)),
        rejected: null,
      }))

      const kept = []
      for (let slot = 0; slot < keys.length; slot += 1) {
        const key = keys[slot]
        const report = diagnostics[slot]
        if (key === purest) {
          kept.push(key)
          continue
        }
        // ① 같은 키 이웃이 거의 없는 얇은 리본은 인물 가장자리에서 태어난 자기 잠식 키예요
        // 다만 순색도가 높고 16칸 이상인 잔류 막은 리본이 아니라 두 번째 막으로 남겨요
        const strongLeftover = (
          report.purity >= purestScore * 0.65
          && report.cohesion >= 0.16
          && report.support >= KEY_MIN_SUPPORT_CELLS
        )
        // 배경: 흩어진 저응집 키에는 두 종류가 있어요. 자기 잠식 리본(12.1, 주 키의
        // 0.01~0.04%)과 머리카락 틈의 잔류 스크린 조각(주 키의 0.10% 이상, 지우면
        // 발색 잔류가 남아요). 지지 비율이 분리대이므로 미미한 것만 리본으로 판정해요.
        const tinyRibbon = report.support < Math.max(
          KEY_MIN_SUPPORT_CELLS,
          primarySupport * KEY_SUPPORT_RATIO,
        )
        if (tinyRibbon && report.cohesion < 0.35 && report.pureScreenRatio < 0.15 && !strongLeftover) {
          report.rejected = 'edge-ribbon'
          continue
        }
        // ①-b 주 키보다 한참 약한 색은 반투명 천·피부 혼합이지 두 번째 막이 아니에요.
        // 배경: 순수 씨앗이 아주 쨍하면 실제 잔류 막(사용자 스크린샷의 #29a866 계열)도 비율로는
        // 절반 아래로 떨어져 여기서 지워졌고, 그 주머니가 반투명 유령으로 남았어요(2026-09-02).
        // 설계 의도: 채도가 높고 면적이 있는 덩어리는 천 혼합이 아니라 흐린 막이므로 남겨요.
        // 천 혼합은 밝은 직물이 섞여 채도가 낮아지는 것으로 갈라요.
        const keyMax = Math.max(key.color[0], key.color[1], key.color[2])
        const keyMin = Math.min(key.color[0], key.color[1], key.color[2])
        const keySaturation = keyMax === 0 ? 0 : (keyMax - keyMin) / keyMax
        const solidMuddyFilm = (
          report.cohesion >= 0.35
          && report.support >= KEY_MIN_SUPPORT_CELLS
          && keySaturation >= 0.45
          && report.purity >= purestScore * 0.3
        )
        if (
          report.purity < purestScore * KEY_PURITY_RATIO
          && report.pureScreenRatio < 0.15
          && !solidMuddyFilm
        ) {
          report.rejected = 'weak-screen'
          continue
        }
        // ② 주 키 대비 지지가 미미하면 스크린을 대표하지 못해요
        if (report.support < Math.max(KEY_MIN_SUPPORT_CELLS, primarySupport * KEY_SUPPORT_RATIO)) {
          report.rejected = 'low-support'
          continue
        }
        // ③ 매칭이 같은 색으로 보는 키는 합치되, 밝기가 멀고 면적이 있는 잔류 막은 남겨요
        const twin = kept.findIndex((item) => (
          chromaDistance(key.color[0], key.color[1], key.color[2], item.color)
          < KEY_CHROMA_MERGE_RADIUS
        ))
        if (twin >= 0) {
          const rgbFar = rgbDistance(key.color, kept[twin].color) >= KEY_RGB_KEEP_DISTANCE
          const solidBlob = report.cohesion >= 0.35
          const strongScreen = report.purity >= purestScore * KEY_PURITY_RATIO
          if (rgbFar && solidBlob && strongScreen) {
            kept.push(key)
            continue
          }
          report.rejected = 'chroma-merged'
          if (purity(key.color) > purity(kept[twin].color)) kept[twin] = key
          continue
        }
        kept.push(key)
      }

      return {
        keys: kept.length > 0 ? kept : [purest],
        diagnostics,
      }
    }

    /**
     * 배경: 원클릭 흐름은 사용자가 키 색을 먼저 찍지 않아도 순색 배경을 알아내야 해요.
     * 설계 의도: 외곽 표본으로 모드를 정한 뒤, 같은 모드의 어두운 잡색과 화면 안쪽
     * 스크린 화소까지 모아 꼬리 군집으로 여러 키를 만들어요.
     * 핵심 제약: 신뢰도가 낮아도 진단값은 반환하지만 호출자가 자동 실행 여부를 판단할 수 있도록
     * confidence와 reliable을 함께 제공해요.
     */
    function analyzeBackground(data, width, height, forcedMode, maxKeys) {
      const samples = collectBorderSamples(data, width, height)
      const modeScores = {}
      for (const mode of MODES) {
        const scores = samples
          .filter((sample) => sample.saturation >= 0.18)
          .map((sample) => scoreForMode(sample.r, sample.g, sample.b, mode))
        modeScores[mode] = quantile(scores, 0.78)
      }

      const mode = forcedMode && forcedMode !== 'auto'
        ? forcedMode
        : MODES.reduce((best, candidate) => (
          modeScores[candidate] > modeScores[best] ? candidate : best
        ), 'green')
      const winningScore = modeScores[mode] || 0
      const candidates = samples.filter((sample) => (
        sample.saturation >= 0.3
        && scoreForMode(sample.r, sample.g, sample.b, mode) >= winningScore * 0.72
      ))
      const screenLike = samples
        .filter((sample) => isScreenLike(sample, mode))
        .concat(collectInteriorScreenSamples(data, width, height, mode))
      const source = screenLike.length >= 8
        ? screenLike
        : (candidates.length >= 8 ? candidates : samples)
      const points = source.map((sample) => [sample.r, sample.g, sample.b])
      const keys = clusterKeyColors(points, mode, maxKeys)
      if (keys.length < (maxKeys || AUTO_MAX_KEYS)) {
        const residual = source.filter((sample) => keys.every((key) => (
          rgbDistance([sample.r, sample.g, sample.b], key.color) >= 40
        )))
        if (residual.length >= 12) {
          const extra = [
            Math.round(quantile(residual.map((sample) => sample.r), 0.5)),
            Math.round(quantile(residual.map((sample) => sample.g), 0.5)),
            Math.round(quantile(residual.map((sample) => sample.b), 0.5)),
          ]
          const extraMax = Math.max(extra[0], extra[1], extra[2])
          const extraMin = Math.min(extra[0], extra[1], extra[2])
          const extraSample = {
            r: extra[0],
            g: extra[1],
            b: extra[2],
            saturation: extraMax === 0 ? 0 : (extraMax - extraMin) / extraMax,
          }
          if (keys.every((key) => rgbDistance(key.color, extra) >= 22) && isScreenLike(extraSample, mode)) {
            keys.push({
              color: extra,
              mode,
              weight: residual.length / source.length,
            })
          }
        }
      }
      // 채집 구역과 작용 구역이 겹쳐 생긴 자기 잠식 키를 여기서 끊어요(PRD 十二 12.1)
      const refined = refineAutoKeys(data, width, height, mode, keys)
      const keyDiagnostics = refined.diagnostics
      // 단일 키 조기 반환은 같은 배열 참조를 돌려주므로 먼저 사본을 떠야 해요
      const survivors = refined.keys.slice()
      const droppedKeyCount = keys.length - survivors.length
      keys.length = 0
      for (const key of survivors) keys.push(key)

      const keyColor = keys[0].color
      const keyColors = keys.map((key) => key.color)
      const residuals = source.map((sample) => {
        let nearest = Infinity
        for (const key of keys) {
          const distance = rgbDistance([sample.r, sample.g, sample.b], key.color)
          if (distance < nearest) nearest = distance
        }
        return nearest
      })
      const impurity = clamp(quantile(residuals.slice(), 0.78) / 48, 0, 1)
      const keyDistances = source.map((sample) => {
        let nearest = Infinity
        for (const key of keys) {
          const distance = chromaDistance(sample.r, sample.g, sample.b, key.color)
          if (distance < nearest) nearest = distance
        }
        return nearest
      })
      const chromaSpread = quantile(keyDistances.slice(), 0.9)
      const consistency = 1 - clamp(quantile(keyDistances, 0.75) / 0.16, 0, 1)
      const strength = clamp((winningScore - 0.12) / 0.72, 0, 1)
      const confidence = clamp(strength * 0.72 + consistency * 0.28, 0, 1)
      // 배경: 고정 용량은 잡색이 큰 AI 스크린의 어두운 꼬리를 남기고, 무작정 최댓값을 쓰면
      // 인물 가장자리의 비슷한 색까지 침식해요.
      // 설계 의도: 다중 키로 설명한 뒤 남은 RGB 불순도와 색도 거리 상위 10%를 함께 읽어
      // 깨끗한 스크린은 64, 잡색 스크린은 최대 88까지 자동으로 넓혀요.
      // 핵심 제약: 인물 내부 보호와 가장자리 연결성은 별도 게이트로 계속 적용하며 88을 넘지 않아요.
      const recommendedTolerance = Math.round(clamp(
        64 + impurity * 18 + clamp(chromaSpread / 0.16, 0, 1) * 6,
        64,
        88,
      ))

      return {
        mode,
        keyColor,
        keyColors,
        keys,
        keyCount: keys.length,
        keyDiagnostics,
        droppedKeyCount,
        impurity,
        chromaSpread,
        recommendedTolerance,
        confidence,
        reliable: confidence >= 0.42 && winningScore >= 0.28,
        score: winningScore,
        sampleCount: samples.length,
        candidateCount: candidates.length,
        screenLikeCount: source.length,
        farCount: source.filter((sample) => (
          rgbDistance([sample.r, sample.g, sample.b], keyColor) >= 22
        )).length,
        modeScores,
      }
    }

    /**
     * 배경: 복원 전경 `F = (P - (1-α)B) / α` 는 α 가 낮을 때 채널을 0~255 밖으로 밀어내고,
     * 클램프되는 순간 보색 얼룩이 돼요. 녹색 배경에서는 洋红 으로 나타나요.
     * 설계 의도: 복원 전경이 합법 색역 안에 존재할 수 있는 최소 α 를 채널별로 구해 하한으로 써요.
     * 핵심 제약: 이 하한은 색을 미화하지 않고 물리적으로 불가능한 해만 잘라내요. 삼중 배경 관측
     * 작업면(`_process/solve_three_background_observation_20260902.mjs`)에서 이관했어요.
     */
    function plateAlphaFloor(color, background, tolerance) {
      // 배경: 엄밀한 `F >= 0` 은 배경 채널이 0 에 가까울 때 1 색계단짜리 양자화 잡음만으로
      // 하한을 1 까지 밀어 올려요. 파란 스크린(R=1)에서 R=0 인 화소가 전부 불투명이 되는 사고를
      // 실제로 만들었어요. 삼중 배경 해법의 `physicalAlphaFloor` 는 포화된 합성 배경만 다루므로
      // 이 문제를 겪지 않아요. 측정된 중앙값 배경 판은 사정이 달라 별도 계약이 필요해요.
      // 설계 의도: 눈에 보이지 않는 클램프 오차 ε 만큼 색역을 넓혀 잡음이 하한을 지배하지 못하게
      // 해요. ε 을 넘는 진짜 색역 이탈만 하한으로 잡아요.
      // 핵심 제약: 이 식은 `physicalAlphaFloor` 의 진부분 일반화예요(B 가 0 이나 255 인 퇴화
      // 지점에서 같은 값을 주고, ε 만큼만 느슨해요). 삼중 배경 작업면이 착지하면 tolerance 인자를
      // 가진 한 벌로 합쳐야 해요(PRD 十二 12.7).
      const slack = typeof tolerance === 'number' ? tolerance : 8
      let floor = 0
      for (let channel = 0; channel < 3; channel += 1) {
        const observed = color[channel]
        const base = background[channel]
        // F >= -ε 을 만족하려면 α >= (base - observed) / (base + ε) 여야 해요
        floor = Math.max(floor, (base - observed) / (base + slack))
        // F <= 255 + ε 을 만족하려면 α >= (observed - base) / (255 - base + ε) 여야 해요
        floor = Math.max(floor, (observed - base) / (255 - base + slack))
      }
      return clamp(floor, 0, 1)
    }

    /**
     * 배경: 배경색을 화소별로 알면 「이 화소에 배경이 얼마나 남았는가」를 직접 물을 수 있어요.
     * 설계 의도: 순색 차분비로 배경 잔량 beta 를 구하고, 복원 전경에 남은 순색 성분을 직교
     * 잔차로 삼아 그 자리의 배경 판을 믿을 수 있는지 함께 돌려줘요.
     * 핵심 제약: 전경 자체가 키 색을 띠면 beta 가 과대평가되므로 호출자는 물리 하한과 연결성
     * 게이트를 함께 적용해야 해요. 반환 alpha 는 아직 사용자 슬라이더가 반영되지 않은 원시값이에요.
     */
    function unmixAgainstBackground(r, g, b, background, mode) {
      const backgroundScore = linearScreenScore(background[0], background[1], background[2], mode)
      if (backgroundScore <= 0.012) {
        return { alpha: 1, beta: 0, residual: 1, usable: false }
      }
      const pixelScore = linearScreenScore(r, g, b, mode)
      const beta = clamp(pixelScore / backgroundScore, 0, 1)
      // 배경: 물리 하한을 Alpha 자체에 걸면 순수 배경 화소까지 불투명으로 끌어올려요.
      // 설계 의도: Alpha 는 순색 차분비만으로 정하고, 하한은 전경 복원의 분모에만 써요.
      const alpha = 1 - beta
      const stable = Math.max(alpha, plateAlphaFloor([r, g, b], background), 0.02)
      const foreground = [
        (r - background[0] * (1 - alpha)) / stable,
        (g - background[1] * (1 - alpha)) / stable,
        (b - background[2] * (1 - alpha)) / stable,
      ]
      // 복원 전경에 순색이 남아 있으면 이 자리의 배경 추정이 틀렸다는 신호예요
      const leftover = Math.max(0, scoreForMode(
        clamp(foreground[0], 0, 255),
        clamp(foreground[1], 0, 255),
        clamp(foreground[2], 0, 255),
        mode,
      ))
      return {
        alpha: clamp(alpha, 0, 1),
        beta,
        residual: clamp(leftover / backgroundScore, 0, 1),
        usable: true,
      }
    }

    /**
     * 배경: 화소마다 독립으로 푼 알파는 얇은 천과 머리카락에서 파편으로 흩어져요.
     * 설계 의도: 반경 5 안에서 밝기가 비슷한 이웃만 신뢰도와 거리로 가중 평균하고 자기 자신을
     * 30%만 남겨 파편을 눌러요.
     * 핵심 제약: 지지 화소가 4개 미만이면 손대지 않아요. 밝기 게이트가 없으면 인물과 배경이
     * 서로 번져 가장자리가 뭉개져요. 삼중 배경 관측 작업면에서 이관한 상수를 그대로 써요.
     */
    function smoothAlphaByLuma(alphaValues, confidence, mask, data, width, height) {
      const count = width * height
      const result = new Float32Array(alphaValues)
      const luma = new Float32Array(count)
      for (let index = 0; index < count; index += 1) {
        const offset = index * 4
        luma[index] = data[offset] * 0.2126 + data[offset + 1] * 0.7152 + data[offset + 2] * 0.0722
      }
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const index = y * width + x
          if (mask[index] === 0) continue
          let weighted = 0
          let total = 0
          let support = 0
          for (let dy = -5; dy <= 5; dy += 1) {
            const ny = y + dy
            if (ny < 0 || ny >= height) continue
            for (let dx = -5; dx <= 5; dx += 1) {
              const nx = x + dx
              if (nx < 0 || nx >= width) continue
              const neighbor = ny * width + nx
              if (mask[neighbor] === 0) continue
              if (Math.abs(luma[neighbor] - luma[index]) > 22) continue
              const weight = confidence[neighbor] / (1 + (dx * dx + dy * dy) * 0.18)
              weighted += alphaValues[neighbor] * weight
              total += weight
              support += 1
            }
          }
          if (support < 4 || total <= 0) continue
          result[index] = alphaValues[index] * 0.3 + (weighted / total) * 0.7
        }
      }
      return result
    }

    /**
     * 배경: 전역 키 색 목록은 공간적으로 변하는 스크린 조명을 표현할 수 없어요. 그늘을 설명하려고
     * 어두운 키를 만들면 그 키가 인물 가장자리를 지우는 되먹임이 생겨요(PRD 十二 12.1).
     * 설계 의도: 확신 스크린 화소만 성긴 격자에 모아 칸마다 중앙값 배경색을 세우고, 인물이 덮어
     * 비어 있는 칸은 이웃 확산으로 메워 화소별 배경 추정 `B(x,y)` 를 만들어요.
     * 핵심 제약: 확산 세대 수를 신뢰도로 기록해 인물 한가운데처럼 근거에서 먼 자리를 호출자가
     * 낮게 볼 수 있게 해요. 스크린이 화면 일부에만 있으면 `reliable` 이 거짓이 되고 호출자는
     * 기존 키 목록 경로로 되돌아가야 해요. 씨앗은 보관된 키 전부예요(PRD 「키 목록 = 건판 종자」).
     * 주 키 하나만 씨앗이면 흐린 잔류 막 주머니가 증거에서 빠지고, 그 자리는 밝은 확산색으로
     * 채워져 선형 반해가 β<1 유령을 만들어요(2026-09-02 사용자 회귀).
     */
    function buildBackgroundPlate(data, width, height, mode, seedColors) {
      const shortSide = Math.max(1, Math.min(width, height))
      const cell = clamp(Math.round(shortSide / 90), 8, 48)
      const cols = Math.ceil(width / cell)
      const rows = Math.ceil(height / cell)
      const cellCount = cols * rows
      // 구 호출자는 [r, g, b] 한 장을 넘겨요. 그대로 단일 씨앗으로 받아요.
      const seedList = Array.isArray(seedColors[0]) ? seedColors : [seedColors]
      const seeds = seedList.map((color) => {
        const sum = color[0] + color[1] + color[2]
        return {
          chroma: sum < 4
            ? [1 / 3, 1 / 3, 1 / 3]
            : [color[0] / sum, color[1] / sum, color[2] / sum],
          minScore: Math.max(0.02, scoreForMode(color[0], color[1], color[2], mode)) * 0.35,
        }
      })

      const samples = new Array(cellCount)
      for (let index = 0; index < cellCount; index += 1) samples[index] = null
      for (let y = 0; y < height; y += 1) {
        const rowBase = y * width
        const cellRow = Math.floor(y / cell) * cols
        for (let x = 0; x < width; x += 1) {
          const offset = (rowBase + x) * 4
          if (data[offset + 3] < 128) continue
          const r = data[offset]
          const g = data[offset + 1]
          const b = data[offset + 2]
          const sum = r + g + b
          if (sum < 4) continue
          // 확신 스크린만 판의 근거가 돼요. 색도는 어느 한 씨앗에 붙고 그 씨앗 기준의
          // 순색 강도도 충분해야 해요. 제곱 거리 비교로 sqrt 를 아껴요(4K 전화소 루프).
          const score = scoreForMode(r, g, b, mode)
          let evidence = false
          for (const seed of seeds) {
            if (score < seed.minScore) continue
            const dr = r / sum - seed.chroma[0]
            const dg = g / sum - seed.chroma[1]
            const db = b / sum - seed.chroma[2]
            if (dr * dr + dg * dg + db * db <= 0.0009) { evidence = true; break }
          }
          if (!evidence) continue
          const cellIndex = cellRow + Math.floor(x / cell)
          let bucket = samples[cellIndex]
          if (!bucket) {
            bucket = { r: [], g: [], b: [] }
            samples[cellIndex] = bucket
          }
          bucket.r.push(r)
          bucket.g.push(g)
          bucket.b.push(b)
        }
      }

      const plateR = new Float32Array(cellCount)
      const plateG = new Float32Array(cellCount)
      const plateB = new Float32Array(cellCount)
      const filled = new Uint8Array(cellCount)
      const generation = new Uint16Array(cellCount)
      const minimumSupport = Math.max(6, Math.round(cell * cell * 0.02))
      let knownCells = 0
      for (let index = 0; index < cellCount; index += 1) {
        const bucket = samples[index]
        if (!bucket || bucket.r.length < minimumSupport) continue
        plateR[index] = quantile(bucket.r, 0.5)
        plateG[index] = quantile(bucket.g, 0.5)
        plateB[index] = quantile(bucket.b, 0.5)
        filled[index] = 1
        knownCells += 1
      }

      if (knownCells === 0) {
        return { cell, cols, rows, knownRatio: 0, reliable: false }
      }

      // 스크린 조명은 공간적으로 매끈하므로 이웃 확산으로 빈 칸을 메워요.
      // 한 칸의 오염이 평균을 끌어가지 못하게 채널별 중앙값을 씁니다(PRD 十二 12.7 ④).
      for (let pass = 1; pass <= cols + rows; pass += 1) {
        let changed = 0
        const next = filled.slice()
        for (let cy = 0; cy < rows; cy += 1) {
          for (let cx = 0; cx < cols; cx += 1) {
            const index = cy * cols + cx
            if (filled[index]) continue
            const neighborR = []
            const neighborG = []
            const neighborB = []
            for (let dy = -1; dy <= 1; dy += 1) {
              const ny = cy + dy
              if (ny < 0 || ny >= rows) continue
              for (let dx = -1; dx <= 1; dx += 1) {
                const nx = cx + dx
                if (nx < 0 || nx >= cols) continue
                const neighbor = ny * cols + nx
                if (!filled[neighbor]) continue
                neighborR.push(plateR[neighbor])
                neighborG.push(plateG[neighbor])
                neighborB.push(plateB[neighbor])
              }
            }
            if (neighborR.length === 0) continue
            plateR[index] = quantile(neighborR, 0.5)
            plateG[index] = quantile(neighborG, 0.5)
            plateB[index] = quantile(neighborB, 0.5)
            generation[index] = pass
            next[index] = 1
            changed += 1
          }
        }
        filled.set(next)
        if (changed === 0) break
      }

      const knownRatio = knownCells / cellCount
      return {
        cell,
        cols,
        rows,
        r: plateR,
        g: plateG,
        b: plateB,
        filled,
        generation,
        knownRatio,
        // 스크린이 화면 일부에만 있으면 확산이 근거 없는 영역까지 뻗어 판을 믿을 수 없어요
        reliable: knownRatio >= 0.18 && knownCells >= 12,
      }
    }

    /**
     * 배경: 격자 배경 판을 화소 좌표에서 읽을 때 칸 경계가 그대로 보이면 안 돼요.
     * 설계 의도: 칸 중심 기준 이중선형 보간으로 매끈한 `B(x, y)` 를 만들고, 확산 세대 수에서
     * 파생한 신뢰도를 함께 돌려줘요.
     * 핵심 제약: 좌표는 이미지 범위 안이어야 하며 판이 `reliable` 일 때만 호출해요.
     */
    function samplePlate(plate, x, y) {
      const { cell, cols, rows } = plate
      const fx = clamp(x / cell - 0.5, 0, cols - 1)
      const fy = clamp(y / cell - 0.5, 0, rows - 1)
      const x0 = Math.floor(fx)
      const y0 = Math.floor(fy)
      const x1 = Math.min(cols - 1, x0 + 1)
      const y1 = Math.min(rows - 1, y0 + 1)
      const tx = fx - x0
      const ty = fy - y0
      const i00 = y0 * cols + x0
      const i10 = y0 * cols + x1
      const i01 = y1 * cols + x0
      const i11 = y1 * cols + x1
      const mix = (channel) => (
        (channel[i00] * (1 - tx) + channel[i10] * tx) * (1 - ty)
        + (channel[i01] * (1 - tx) + channel[i11] * tx) * ty
      )
      const farthest = Math.max(
        plate.generation[i00],
        plate.generation[i10],
        plate.generation[i01],
        plate.generation[i11],
      )
      return {
        color: [mix(plate.r), mix(plate.g), mix(plate.b)],
        // 근거 칸에서 멀어질수록 판을 덜 믿어요
        trust: 1 - smoothstep(1, 9, farthest),
      }
    }

    /**
     * 배경: 알파 계산은 색상 유사도, 순색 강도, 채도를 함께 봐야 그림자와 압축 잡음에 견뎌요.
     * 설계 의도: 사용자 tolerance를 색상 반경으로 바꾸고, 차분 점수는 보조 증거로 합성해
     * 같은 색상의 명암 변화는 유지하면서 다른 색 전경을 분리해요.
     * 핵심 제약: 이 값은 배경 가능성 0~255이며 최종 알파가 아니에요.
     */
    function backgroundLikelihood(r, g, b, mode, keyColor, tolerance) {
      const distance = chromaDistance(r, g, b, keyColor)
      const radius = 0.055 + clamp(tolerance, 0, 100) * 0.00245
      const hueMatch = 1 - smoothstep(radius * 0.42, radius, distance)
      const maximum = Math.max(r, g, b)
      const minimum = Math.min(r, g, b)
      const saturation = maximum === 0 ? 0 : (maximum - minimum) / maximum
      const saturationGate = smoothstep(0.07, 0.31, saturation)
      const keyScore = Math.max(0.04, scoreForMode(
        keyColor[0],
        keyColor[1],
        keyColor[2],
        mode,
      ))
      const pixelScore = Math.max(0, scoreForMode(r, g, b, mode))
      // 키 차분의 비율은 합성식에서 배경이 남은 비율의 근사치예요. 검은 머리카락이 녹색
      // 스크린과 50%로 섞이면 점수도 약 50%가 되므로 이를 hue 일치보다 먼저 보존해야 해요.
      const strengthMatch = clamp(pixelScore / keyScore, 0, 1)
      const combined = strengthMatch * (0.24 + hueMatch * 0.76) * saturationGate
      return Math.round(clamp(combined, 0, 1) * 255)
    }

    /**
     * 배경: 인물 내부의 비슷한 색을 지키려면 색만 비교하지 않고 화면 바깥 배경과의 연결성을 봐야 해요.
     * 설계 의도: 느슨한 배경 후보를 만든 뒤 네 방향 flood fill로 테두리와 이어진 영역만 표시해요.
     * 핵심 제약: 완전히 둘러싸인 실제 배경 구멍은 후속 단계의 exact-key 예외가 처리해요.
     */
    function floodConnectedBackground(likelihood, width, height, minimum) {
      const count = width * height
      const connected = new Uint8Array(count)
      let candidateCount = 0
      for (let index = 0; index < count; index += 1) {
        if (likelihood[index] >= minimum) candidateCount += 1
      }
      const queue = new Int32Array(Math.max(1, candidateCount))
      let read = 0
      let write = 0

      /**
       * 배경: 네 변에서 같은 모서리를 여러 번 만날 수 있어 중복 큐 삽입을 막아야 해요.
       * 설계 의도: 후보이면서 아직 방문하지 않은 화소만 즉시 표시하고 큐에 넣어요.
       * 핵심 제약: queue 크기는 전체 후보 수로 잡았으므로 후보 판정을 통과한 화소만 넣어야 해요.
       */
      function seed(index) {
        if (connected[index] || likelihood[index] < minimum) return
        connected[index] = 1
        queue[write] = index
        write += 1
      }

      for (let x = 0; x < width; x += 1) {
        seed(x)
        seed((height - 1) * width + x)
      }
      for (let y = 1; y < height - 1; y += 1) {
        seed(y * width)
        seed(y * width + width - 1)
      }

      while (read < write) {
        const index = queue[read]
        read += 1
        const x = index % width
        const left = index - 1
        const right = index + 1
        const up = index - width
        const down = index + width
        if (x > 0) seed(left)
        if (x + 1 < width) seed(right)
        if (up >= 0) seed(up)
        if (down < count) seed(down)
      }
      return connected
    }

    // 배경: 아래 두 숫자는 2026-09-02 계측(`_process/measure_pocket_gate_20260902.mjs`)의
    // 분리 띠에서 나왔어요. 머리 가닥에 갇힌 잔막은 색도 거리 0.016~0.136, 면적 비율
    // 0.000042~0.0036 이고, 지켜야 하는 녹색 전경 물체는 색도 0.340, 면적 0.111 이에요.
    // 두 축 모두 한 자릿수 이상 벌어져 있어 띠 중앙에 임계를 둘 수 있어요.
    const POCKET_CHROMA_MAX = 0.2
    const POCKET_AREA_RATIO_MAX = 0.02
    const POCKET_SCORE_MIN = 0.1

    /**
     * 배경: 내부 보호 게이트는 「경계와 이어지지 않은 화소는 지우지 않는다」로 인물 안의 녹색
     * 소품을 지켰지만, 머리 가닥 사이에 갇힌 진짜 스크린까지 통째로 살렸어요. 2026-09-02 계측
     * 에서 눈에 보이는 녹색 잔량의 86.6% 가 이 게이트의 방류분이었어요(PRD 十三 13.4).
     * 설계 의도: 갇힌 덩어리를 하나씩 세어 「밝기를 뺀 색도 방향이 키와 같고」 + 「면적이 화면
     * 대비 임계 이하」인 것만 배경으로 되돌려요. 색도만 보면 같은 색 소품을 잃고, 면적만 보면
     * 작은 소품을 잃으므로 두 조건을 모두 요구해요.
     * 핵심 제약: 테두리에 닿은 덩어리는 이미 연결성 판정이 처리했으니 건너뛰어요. 전경이
     * 스크린과 정확히 같은 색이면 이 게이트도 갈라내지 못하고, 그건 단관측의 고유 한계예요.
     */
    function findEnclosedScreenPockets(input, width, height, keys, keyIndex, mode, connected) {
      const count = width * height
      const candidate = new Uint8Array(count)
      for (let index = 0; index < count; index += 1) {
        if (connected[index] === 1) continue
        const offset = index * 4
        if (input[offset + 3] < 8) continue
        const score = scoreForMode(input[offset], input[offset + 1], input[offset + 2], mode)
        if (score >= POCKET_SCORE_MIN) candidate[index] = 1
      }

      const pocket = new Uint8Array(count)
      const visited = new Uint8Array(count)
      const stack = new Int32Array(count)
      const component = new Int32Array(count)
      const areaLimit = Math.max(4, Math.round(count * POCKET_AREA_RATIO_MAX))
      let pocketPixels = 0
      let pocketComponents = 0

      for (let start = 0; start < count; start += 1) {
        if (candidate[start] === 0 || visited[start] === 1) continue
        let top = 0
        let size = 0
        let touchesBorder = false
        stack[top] = start
        top += 1
        visited[start] = 1
        while (top > 0) {
          top -= 1
          const index = stack[top]
          component[size] = index
          size += 1
          const x = index % width
          const y = (index - x) / width
          if (x === 0 || y === 0 || x + 1 === width || y + 1 === height) touchesBorder = true
          if (x > 0 && candidate[index - 1] === 1 && visited[index - 1] === 0) {
            visited[index - 1] = 1
            stack[top] = index - 1
            top += 1
          }
          if (x + 1 < width && candidate[index + 1] === 1 && visited[index + 1] === 0) {
            visited[index + 1] = 1
            stack[top] = index + 1
            top += 1
          }
          if (y > 0 && candidate[index - width] === 1 && visited[index - width] === 0) {
            visited[index - width] = 1
            stack[top] = index - width
            top += 1
          }
          if (y + 1 < height && candidate[index + width] === 1 && visited[index + width] === 0) {
            visited[index + width] = 1
            stack[top] = index + width
            top += 1
          }
        }
        if (touchesBorder || size > areaLimit) continue

        const distances = []
        for (let slot = 0; slot < size; slot += 1) {
          const index = component[slot]
          const offset = index * 4
          const key = keys[keyIndex[index]] || keys[0]
          distances.push(chromaDistance(
            input[offset], input[offset + 1], input[offset + 2], key.color,
          ))
        }
        distances.sort((a, b) => a - b)
        if (quantile(distances, 0.5) > POCKET_CHROMA_MAX) continue

        for (let slot = 0; slot < size; slot += 1) {
          pocket[component[slot]] = 1
        }
        pocketPixels += size
        pocketComponents += 1
      }

      return { mask: pocket, pixels: pocketPixels, components: pocketComponents }
    }

    /**
     * 배경: 번짐 억제로 색도를 낮춰도 불투명하게 남은 키 유사 외곽은 검은 배경에서 색 띠로 보여요.
     * 설계 의도: 경계 연결 배경에서 키 유사 화소만 따라 제한 거리로 들어가며 Alpha를 추가 감쇠해요.
     * 핵심 제약: 키 유사도가 끊긴 전경을 건너뛰지 않아 고립된 내부 동색을 건드리지 않고, 강도 0은 무연산이에요.
     */
    function applyResidualTransparency(
      alphaBytes,
      likelihood,
      connected,
      width,
      height,
      minimum,
      strength,
    ) {
      const amount = clamp(strength, 0, 100) / 100
      if (amount <= 0 || !connected) return 0

      const count = width * height
      const maximumDistance = 1 + Math.round(amount * 7)
      const unseen = 255
      const distance = new Uint8Array(count)
      distance.fill(unseen)
      const queue = new Int32Array(count)
      let read = 0
      let write = 0

      for (let index = 0; index < count; index += 1) {
        if (connected[index] !== 1) continue
        distance[index] = 0
        queue[write] = index
        write += 1
      }

      /**
       * 배경: 단순 거리 팽창은 얇은 전경을 가로질러 내부의 같은 색까지 투명하게 만들 수 있어요.
       * 설계 의도: 배경 가능성이 0보다 큰 연속 화소만 따라가 색상 연결이 끊긴 곳에서 전파를 멈춰요.
       * 핵심 제약: 각 화소를 한 번만 큐에 넣고 최대 거리 밖은 방문하지 않아요.
       */
      function spread(index, neighbor) {
        if (
          neighbor < 0
          || neighbor >= count
          || distance[neighbor] !== unseen
          || likelihood[neighbor] <= 0
        ) return
        const nextDistance = distance[index] + 1
        if (nextDistance > maximumDistance) return
        distance[neighbor] = nextDistance
        queue[write] = neighbor
        write += 1
      }

      while (read < write) {
        const index = queue[read]
        read += 1
        if (distance[index] >= maximumDistance) continue
        const x = index % width
        if (x > 0) spread(index, index - 1)
        if (x + 1 < width) spread(index, index + 1)
        if (index >= width) spread(index, index - width)
        if (index + width < count) spread(index, index + width)
      }

      let adjusted = 0
      const likelihoodScale = Math.max(1, minimum)
      for (let index = 0; index < count; index += 1) {
        const alpha = alphaBytes[index]
        const pixelDistance = distance[index]
        if (alpha <= 2 || pixelDistance === unseen) continue
        const colorWeight = clamp(likelihood[index] / likelihoodScale, 0, 1)
        const edgeWeight = 1 - pixelDistance / (maximumDistance + 1)
        const reduction = amount * colorWeight * edgeWeight
        const nextAlpha = Math.round(alpha * (1 - reduction))
        if (nextAlpha >= alpha) continue
        alphaBytes[index] = nextAlpha
        adjusted += 1
      }
      return adjusted
    }

    /**
     * 배경: 작은 알파에서 역혼합한 RGB는 미세한 알파 오차도 보색 테두리로 크게 증폭해요.
     * 설계 의도: 낮은 알파 화소만 가장 가까운 신뢰 전경색에서 너비 우선으로 색을 물려받고,
     * 알파 자체는 보존해 부드러운 가장자리를 유지해요.
     * 핵심 제약: 완전 투명 화소는 탐색 대상에서 제외하고, 신뢰 화소와 연결되지 않은 섬은
     * 안정화된 역혼합 색을 그대로 사용해요.
     */
    function extendTrustedColors(output, alphaBytes, width, height, trustAlpha) {
      const count = width * height
      const trustByte = Math.round(clamp(trustAlpha, 0.5, 0.98) * 255)
      let targetCount = 0
      for (let index = 0; index < count; index += 1) {
        const alpha = alphaBytes[index]
        if (alpha > 0 && alpha < trustByte) targetCount += 1
      }
      if (targetCount === 0) return

      const owner = new Int32Array(count)
      owner.fill(-1)
      const queue = new Int32Array(targetCount)
      let read = 0
      let write = 0

      for (let index = 0; index < count; index += 1) {
        const alpha = alphaBytes[index]
        if (alpha >= trustByte) owner[index] = index
      }

      /**
       * 배경: 낮은 알파 띠의 첫 줄은 신뢰 전경과 직접 맞닿아 있어 색 전파의 시작점이 돼요.
       * 설계 의도: 주변 네 화소 중 신뢰 소유자가 있으면 그 소유자를 상속하고 큐에 넣어요.
       * 핵심 제약: target 화소만 큐에 넣어 queue 용량을 넘지 않아요.
       */
      function seedFromNeighbor(index, neighbor) {
        if (
          alphaBytes[index] <= 0
          || alphaBytes[index] >= trustByte
          || owner[index] !== -1
          || owner[neighbor] === -1
        ) return
        owner[index] = owner[neighbor]
        queue[write] = index
        write += 1
      }

      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const index = y * width + x
          if (alphaBytes[index] <= 0 || alphaBytes[index] >= trustByte) continue
          if (x > 0) seedFromNeighbor(index, index - 1)
          if (x + 1 < width) seedFromNeighbor(index, index + 1)
          if (y > 0) seedFromNeighbor(index, index - width)
          if (y + 1 < height) seedFromNeighbor(index, index + width)
        }
      }

      /**
       * 배경: 첫 줄 뒤의 저알파 화소도 같은 신뢰색 영역에서 차례로 색을 받아야 해요.
       * 설계 의도: 이미 소유자가 정해진 화소에서 네 방향으로만 전파해 대각선 누출을 줄여요.
       * 핵심 제약: 투명 배경을 건너 다른 실루엣의 색을 가져오지 않아요.
       */
      function spread(index, neighbor) {
        if (
          neighbor < 0
          || neighbor >= count
          || alphaBytes[neighbor] <= 0
          || alphaBytes[neighbor] >= trustByte
          || owner[neighbor] !== -1
        ) return
        owner[neighbor] = owner[index]
        queue[write] = neighbor
        write += 1
      }

      while (read < write) {
        const index = queue[read]
        read += 1
        const x = index % width
        if (x > 0) spread(index, index - 1)
        if (x + 1 < width) spread(index, index + 1)
        if (index >= width) spread(index, index - width)
        if (index + width < count) spread(index, index + width)
      }

      for (let index = 0; index < count; index += 1) {
        if (alphaBytes[index] <= 0 || alphaBytes[index] >= trustByte) continue
        const source = owner[index]
        if (source < 0) continue
        const targetOffset = index * 4
        const sourceOffset = source * 4
        output[targetOffset] = output[sourceOffset]
        output[targetOffset + 1] = output[sourceOffset + 1]
        output[targetOffset + 2] = output[sourceOffset + 2]
      }
    }

    /**
     * 배경: 키 색의 반사나 안티앨리어싱 잔색은 알파가 맞아도 검은 배경에서 선명하게 보여요.
     * 설계 의도: 해당 키 모드의 우세 채널만 이웃 채널 수준으로 제한적으로 당겨요.
     * 핵심 제약: 채널을 반대 방향으로 밀지 않고 제거량을 현재 초과분 안으로 제한해 보색 띠를 막아요.
     */
    /**
     * 배경: 번짐 억제가 幕 성분을 덜어낼 때 그 자리를 아무것도 채우지 않으면, 화소는 회색과
     * 보색 쪽으로 떨어져요. 초록 幕에서는 洋红 테두리로 나타나요. 2026-09-02 새벽에 추적한
     * 분홍 테두리가 이 동작이고, 업계 키어(Keylight)는 이 자리를 **Despill Bias** 라는
     * 별도 취색으로 되돌려 넣어요(PRD 十三 13.3).
     * 설계 의도: 불투명 전경에서 「幕 성분이 없는 살색·의복색」의 채널별 중앙값을 뽑아 편향색을
     * 만들어요. 사람이 살색을 찍어 주는 Keylight 의 동작을 전자동으로 대신해요. Alpha 판정에
     * 쓰는 키와 독립이므로, 두 판정이 서로를 오염시키지 않아요.
     * 핵심 제약: 표본이 계약 수 미만이면 null 을 돌려 호출부가 현행 감산으로 되돌아가게 해요.
     * 추정에 반투명 화소를 넣지 않아요. 그 화소는 이미 幕 성분을 품고 있어 편향색을 幕 쪽으로
     * 끌어당겨요(그러면 편향이 幕色을 되돌려 넣는 일이 돼요).
     */
    function estimateDespillBias(output, alphaBytes, mode) {
      const samples = [[], [], []]
      const step = Math.max(1, Math.round(Math.sqrt(alphaBytes.length / 60000)))
      for (let index = 0; index < alphaBytes.length; index += step) {
        if (alphaBytes[index] < 250) continue
        const offset = index * 4
        const r = output[offset]
        const g = output[offset + 1]
        const b = output[offset + 2]
        // 幕 방향 성분이 남아 있는 화소는 편향 추정에서 빼요
        if (scoreForMode(r, g, b, mode) > 0.02) continue
        // 거의 검은 화소는 색상 방향을 신뢰할 수 없어요
        if (r + g + b < 90) continue
        samples[0].push(r)
        samples[1].push(g)
        samples[2].push(b)
      }
      if (samples[0].length < 64) return null
      const bias = samples.map((list) => {
        list.sort((left, right) => left - right)
        return list[list.length >> 1]
      })
      const sum = bias[0] + bias[1] + bias[2]
      if (sum < 24) return null
      return bias
    }

    /**
     * 배경: 幕 성분을 덜어낸 자리를 편향색으로 채우되, 밝기를 올리면 없던 빛을 만들어요.
     * 실제로 그렇게 하면 머리카락 가장자리가 배경보다 밝게 빛나요.
     * 설계 의도: 편향색의 **색도 방향**만 빌려 와서, 덜어낸 양을 그 비율로 나눠 넣어요. 넣는
     * 총량은 덜어낸 총량을 넘지 않아요. 즉 이 연산은 밝기 보존 이하의 재분배예요.
     * 핵심 제약: 幕 채널 자신에게는 되돌려 넣지 않아요. 되돌리면 억제가 무효가 돼요.
     */
    function redistributeSpill(r, g, b, removed, bias, mode) {
      const sum = bias[0] + bias[1] + bias[2]
      if (sum <= 0 || removed <= 0) return [r, g, b]
      const share = [bias[0] / sum, bias[1] / sum, bias[2] / sum]
      const keyChannel = mode === 'green' ? 1 : mode === 'blue' ? 2 : -1
      let openShare = 0
      for (let channel = 0; channel < 3; channel += 1) {
        if (channel === keyChannel) continue
        // magenta 幕는 R·B 두 채널을 덜어내므로 되돌릴 자리는 G 뿐이에요
        if (keyChannel === -1 && channel !== 1) continue
        openShare += share[channel]
      }
      if (openShare <= 0) return [r, g, b]
      const result = [r, g, b]
      for (let channel = 0; channel < 3; channel += 1) {
        if (channel === keyChannel) continue
        if (keyChannel === -1 && channel !== 1) continue
        result[channel] += removed * (share[channel] / openShare)
      }
      return result
    }

    function suppressSpill(output, alphaBytes, likelihood, keys, keyIndex, strength, bias) {
      const amount = clamp(strength, 0, 100) / 100
      if (amount <= 0) return
      for (let index = 0; index < alphaBytes.length; index += 1) {
        const alpha = alphaBytes[index] / 255
        if (alpha <= 0) continue
        const offset = index * 4
        let r = output[offset]
        let g = output[offset + 1]
        let b = output[offset + 2]
        const edgeWeight = clamp((1 - alpha) * 0.82 + likelihood[index] / 510, 0, 1)
        const scale = amount * edgeWeight
        const mode = (keys[keyIndex[index]] || keys[0] || {}).mode
        let removed = 0
        if (mode === 'green') {
          removed = Math.max(0, g - Math.max(r, b)) * scale
          g -= removed
        } else if (mode === 'blue') {
          removed = Math.max(0, b - Math.max(r, g)) * scale
          b -= removed
        } else {
          const excess = Math.max(0, Math.min(r, b) - g) * scale
          r -= excess
          b -= excess
          removed = excess * 2
        }
        if (bias && removed > 0) {
          const filled = redistributeSpill(r, g, b, removed, bias, mode)
          r = filled[0]
          g = filled[1]
          b = filled[2]
        }
        output[offset] = Math.round(clamp(r, 0, 255))
        output[offset + 1] = Math.round(clamp(g, 0, 255))
        output[offset + 2] = Math.round(clamp(b, 0, 255))
      }
    }

    /**
     * 배경: 예전 호출은 keyColor 하나만 넘기고, 새 호출은 keyColors 배열을 넘기므로
     * 두 계약을 한 목록으로 맞춰야 미리보기와 회귀 테스트가 갈라지지 않아요.
     * 설계 의도: 배열이 있으면 그것을 쓰고, 없으면 단일 키를 한 칸 목록으로 올려요.
     * 핵심 제약: 둘 다 없으면 null 을 돌려 분석 군집이 권위를 가져요.
     */
    function requestedKeyList(options) {
      if (Array.isArray(options.keyColors) && options.keyColors.length > 0) {
        return options.keyColors
      }
      if (Array.isArray(options.keyColor) && options.keyColor.length >= 3) {
        return [options.keyColor]
      }
      return null
    }

    /**
     * 배경: UI 미리보기와 Worker 내보내기는 같은 단계 진행률과 결과 통계를 필요로 해요.
     * 설계 의도: 원본 RGBA와 옵션만 받아 새 RGBA, 실측 옵션, 투명도 통계를 반환하는 순수 처리기로 만들어요.
     * 핵심 제약: 입력 버퍼를 수정하지 않으며, 진행 콜백은 선택 사항이고 계산 결과에 영향을 주지 않아요.
     */
    function processImageData(input, width, height, requestedOptions, onProgress) {
      if (!input || input.length !== width * height * 4) {
        throw new Error('RGBA_BUFFER_SIZE_MISMATCH')
      }
      const progress = typeof onProgress === 'function' ? onProgress : function noop() {}
      const options = Object.assign({}, DEFAULT_OPTIONS, requestedOptions || {})
      const analysis = analyzeBackground(
        input,
        width,
        height,
        options.mode === 'auto' ? undefined : options.mode,
        options.maxKeys,
      )
      const keys = normalizeKeys(
        requestedKeyList(options),
        options.mode,
        analysis,
      )
      const mode = options.mode === 'auto' ? keys[0].mode : options.mode
      const keyColor = keys[0].color
      const count = width * height
      const likelihood = new Uint8Array(count)
      const keyIndex = new Uint8Array(count)
      progress(0.04, 'measure')

      for (let index = 0; index < count; index += 1) {
        const offset = index * 4
        let best = 0
        let bestKey = 0
        for (let keySlot = 0; keySlot < keys.length; keySlot += 1) {
          const value = backgroundLikelihood(
            input[offset],
            input[offset + 1],
            input[offset + 2],
            keys[keySlot].mode,
            keys[keySlot].color,
            options.tolerance,
          )
          if (value > best) {
            best = value
            bestKey = keySlot
          }
        }
        likelihood[index] = best
        keyIndex[index] = bestKey
      }
      progress(0.22, 'likelihood')

      /**
       * 배경: 전역 키 목록은 공간적으로 변하는 스크린 조명을 표현하지 못해 그늘을 설명하려면
       * 어두운 키가 필요하고, 그 키가 인물 가장자리를 지워요. 화소별 배경 추정이 있으면 조명
       * 변화는 판이 흡수하고 키는 색도 하나만 담당하면 돼요(PRD 十二 12.2).
       * 설계 의도: 판이 서면 배경 잔량 `beta` 를 선형 반해로 구해 `likelihood` 자리에 그대로
       * 꽂아요. 이렇게 하면 허용치·부드러움·수축·연결성 게이트·잔여 투명도 등 하류 계약이
       * 하나도 바뀌지 않고 추정식만 교체돼요.
       * 핵심 제약: 판을 세울 근거가 부족하면(`reliable` 거짓) 손대지 않고 기존 키 목록 경로로
       * 되돌아가요. 되돌린 사실은 지표로 남겨 사용자가 화면에서 확인할 수 있어야 해요.
       */
      let plateApplied = false
      let plateFallbackReason = options.backgroundPlate === false ? 'disabled' : null
      let plate = null
      if (options.backgroundPlate !== false) {
        // 배경: 씨앗을 무조건 전체 키로 하면 베일 수채 혼합색 키(내聚 0.18, 순수 스크린 근거 0)까지
        // 판 증거가 되어 반투명 직물에 격자 구멍을 냈어요(2026-09-02 웨딩 사례).
        // 설계 의도: 자동 키는 순수 스크린 근거가 있거나 실심 덩어리일 때만 씨앗으로 받아요.
        // 진단이 없는 키(사용자 수동 키)는 사용자가 배경이라고 판정한 것이므로 그대로 받아요.
        const diagnosticsByHex = new Map()
        for (const item of (analysis.keyDiagnostics || [])) {
          diagnosticsByHex.set(rgbToHex(item.color), item)
        }
        const plateSeeds = keys
          .filter((key) => {
            if (key.mode !== mode) return false
            const diagnostic = diagnosticsByHex.get(rgbToHex(key.color))
            if (!diagnostic) return true
            return diagnostic.pureScreenRatio >= 0.15 || diagnostic.cohesion >= 0.35
          })
          .map((key) => key.color)
        plate = buildBackgroundPlate(
          input,
          width,
          height,
          mode,
          plateSeeds.length > 0 ? plateSeeds : keyColor,
        )
        if (!plate.reliable) {
          plateFallbackReason = 'insufficient-screen-evidence'
        } else {
          const rawAlpha = new Float32Array(count)
          const confidence = new Uint8Array(count)
          const softMask = new Uint8Array(count)
          for (let y = 0; y < height; y += 1) {
            const rowBase = y * width
            for (let x = 0; x < width; x += 1) {
              const index = rowBase + x
              const offset = index * 4
              const sample = samplePlate(plate, x, y)
              const solved = unmixAgainstBackground(
                input[offset],
                input[offset + 1],
                input[offset + 2],
                sample.color,
                mode,
              )
              rawAlpha[index] = solved.alpha
              confidence[index] = Math.round(
                clamp(sample.trust * (1 - solved.residual), 0, 1) * 255,
              )
              // 완전 투명·완전 불투명은 건드리지 않고 전이 띠만 평활해요
              if (solved.usable && solved.alpha > 0.004 && solved.alpha < 0.996) {
                softMask[index] = 1
              }
            }
          }
          const smoothed = smoothAlphaByLuma(
            rawAlpha, confidence, softMask, input, width, height,
          )
          // 배경: 판 값으로 전면 교체하면 두 번째 이후 키(자동 잔류 막 키와 사용자가 손으로
          // 추가한 수리 키)가 전부 무력해져요. 실제 회귀: 머리 뒤 흐린 녹색 주머니가 예전에는
          // 키 매칭으로 통째 지워졌는데, 판의 선형 반해가 β<1 을 주며 반투명 유령이 됐어요.
          // 설계 의도: 키 매칭이 「이 화소는 키 색 그 자체」라고 결정적으로 말할 때(≥248)만
          // 키 판정을 남기고, 나머지는 전부 판의 선형 반해를 써요. 중간 강도까지 최대값을
          // 취하면 반투명 직물 위에서 두 판정이 자리마다 다른 승자를 내 띠 얼룩이 생겨요.
          for (let index = 0; index < count; index += 1) {
            const plateValue = Math.round(clamp(1 - smoothed[index], 0, 1) * 255)
            likelihood[index] = likelihood[index] >= 248
              ? Math.max(likelihood[index], plateValue)
              : plateValue
          }
          plateApplied = true
        }
      }
      progress(0.3, 'background-plate')

      const toleranceShift = (clamp(options.tolerance, 0, 100) - 50) / 250
      const alphaGamma = 1.5 - clamp(options.softness, 0, 100) * 0.01
      const floodMinimum = Math.round(8 + (100 - clamp(options.tolerance, 0, 100)) * 0.34)
      const edgeConnected = floodConnectedBackground(likelihood, width, height, floodMinimum)
      const connected = options.protectInterior ? edgeConnected : null
      const pocket = options.protectInterior && options.enclosedPocket !== false
        ? findEnclosedScreenPockets(input, width, height, keys, keyIndex, mode, edgeConnected)
        : null
      progress(0.42, 'connectivity')

      const alphaBytes = new Uint8Array(count)
      const output = new Uint8ClampedArray(input.length)
      const shrinkBias = clamp(options.shrink, 0, 30) / 150

      for (let index = 0; index < count; index += 1) {
        const offset = index * 4
        const sourceAlpha = input[offset + 3] / 255
        const exactEnclosedBackground = likelihood[index] >= 248
        const removable = !options.protectInterior
          || connected[index] === 1
          || exactEnclosedBackground
          || (pocket !== null && pocket.mask[index] === 1)
        let alpha = sourceAlpha
        if (removable) {
          const baseAlpha = 1 - likelihood[index] / 255
          const shiftedAlpha = toleranceShift >= 0
            ? (baseAlpha - toleranceShift) / Math.max(0.001, 1 - toleranceShift)
            : baseAlpha * (1 - toleranceShift) - toleranceShift
          const keyAlpha = Math.pow(clamp(shiftedAlpha, 0, 1), alphaGamma)
          alpha = sourceAlpha * keyAlpha
        }
        alpha = clamp((alpha - shrinkBias) / Math.max(0.001, 1 - shrinkBias), 0, 1)
        alphaBytes[index] = Math.round(alpha * 255)
      }

      const residualAdjusted = applyResidualTransparency(
        alphaBytes,
        likelihood,
        edgeConnected,
        width,
        height,
        floodMinimum,
        options.residualAlpha,
      )
      progress(0.56, 'residual-alpha')

      let transparent = 0
      let semiTransparent = 0
      for (let index = 0; index < count; index += 1) {
        const offset = index * 4
        const alphaByte = alphaBytes[index]
        const alpha = alphaByte / 255
        if (alphaByte <= 2) transparent += 1
        else if (alphaByte < 253) semiTransparent += 1
        if (alpha <= 0.001) {
          output[offset] = 0
          output[offset + 1] = 0
          output[offset + 2] = 0
          output[offset + 3] = 0
          continue
        }

        // 배경: 판이 서면 그 화소의 실제 배경색을 알므로 가장 가까운 키보다 정확한 반해가 돼요.
        const background = plateApplied
          ? samplePlate(plate, index % width, (index / width) | 0).color
          : keys[keyIndex[index]].color
        // 배경: 고정 하한 0.12 는 α 가 낮은 자리에서 복원 전경을 색역 밖으로 밀어내 보색 얼룩을
        // 만들어요. 녹색 배경에서는 洋红 으로 나타나요(PRD 十二 12.7 ①).
        // 설계 의도: 복원 전경이 합법 색역 안에 존재할 수 있는 최소 α 를 나눗셈 분모로 써요.
        // 핵심 제약: 출력 Alpha 자체는 사용자 슬라이더 결과를 그대로 유지하고 분모만 보정해요.
        const stableAlpha = Math.max(
          alpha,
          plateAlphaFloor([input[offset], input[offset + 1], input[offset + 2]], background),
          0.02,
        )
        output[offset] = Math.round(clamp(
          (input[offset] - background[0] * (1 - alpha)) / stableAlpha,
          0,
          255,
        ))
        output[offset + 1] = Math.round(clamp(
          (input[offset + 1] - background[1] * (1 - alpha)) / stableAlpha,
          0,
          255,
        ))
        output[offset + 2] = Math.round(clamp(
          (input[offset + 2] - background[2] * (1 - alpha)) / stableAlpha,
          0,
          255,
        ))
        output[offset + 3] = alphaByte
      }
      progress(0.68, 'alpha')

      extendTrustedColors(
        output,
        alphaBytes,
        width,
        height,
        Number(options.trustAlpha) || DEFAULT_OPTIONS.trustAlpha,
      )
      progress(0.86, 'extend')
      // 배경: 편향색 추정은 색 연장이 끝난 뒤에 해야 해요. 그 전에는 저 Alpha 자리의 RGB 가
      // 아직 나눗셈 잡음이라 중앙값을 흔들어요.
      // 설계 의도: 사용자가 `despillBias` 를 지정하면 그것을 쓰고, `despillBias: false` 면
      // 현행 감산으로 되돌리고, 지정이 없으면 불투명 전경에서 자동 추정해요(PRD 十三 13.3).
      const despillBias = options.despillBias === false
        ? null
        : (Array.isArray(options.despillBias) && options.despillBias.length >= 3
          ? options.despillBias.slice(0, 3)
          : estimateDespillBias(output, alphaBytes, mode))
      suppressSpill(
        output, alphaBytes, likelihood, keys, keyIndex, options.despill, despillBias,
      )
      progress(1, 'complete')

      return {
        data: output,
        analysis: Object.assign({}, analysis, {
          mode,
          keyColor,
          keyColors: keys.map((key) => key.color.slice()),
          keys,
          keyCount: keys.length,
        }),
        metrics: {
          transparentRatio: transparent / count,
          semiTransparentRatio: semiTransparent / count,
          residualAdjustedRatio: residualAdjusted / count,
          toleranceShift,
          alphaGamma,
          plateApplied,
          plateFallbackReason,
          plateKnownRatio: plate ? plate.knownRatio : 0,
          plateCell: plate ? plate.cell : 0,
          // 편향색은 계측과 화면 표시가 같은 값을 봐야 「무엇으로 되돌려 넣었는지」를 검증할 수
          // 있어요. 추정에 실패해 현행 감산으로 되돌아간 경우도 구분해서 돌려줘요.
          despillBias: despillBias ? despillBias.slice() : null,
          despillBiasSource: options.despillBias === false
            ? 'disabled'
            : (Array.isArray(options.despillBias) && options.despillBias.length >= 3
              ? 'user'
              : (despillBias ? 'auto' : 'insufficient-foreground')),
          // 갇힌 잔막을 몇 덩이·몇 화소 되돌렸는지는 게이트가 실제로 일했는지 보는 유일한 창이에요.
          enclosedPocketPixels: pocket ? pocket.pixels : 0,
          enclosedPocketComponents: pocket ? pocket.components : 0,
        },
      }
    }

    /**
     * 배경: 색상 입력기와 진단 표시는 같은 16진수 변환을 사용해야 표시값과 실제 계산값이 맞아요.
     * 설계 의도: RGB 배열을 항상 대문자 6자리 HEX로 직렬화해 비교와 복사가 쉬워요.
     * 핵심 제약: 범위를 벗어난 채널은 0~255로 포화해 유효한 CSS 색만 반환해요.
     */
    function rgbToHex(color) {
      return `#${color.map((value) => (
        Math.round(clamp(value, 0, 255)).toString(16).padStart(2, '0')
      )).join('').toUpperCase()}`
    }

    /**
     * 배경: 브라우저 color input은 HEX 문자열을 주지만 화소 알고리즘은 RGB 배열을 받아요.
     * 설계 의도: 3자리와 6자리 표기를 모두 정규화하고 잘못된 값은 명시적으로 거부해요.
     * 핵심 제약: 알파가 포함된 8자리 HEX는 이 도구의 키 색 계약 밖이라 받지 않아요.
     */
    function hexToRgb(value) {
      const normalized = String(value || '').trim().replace(/^#/, '')
      const expanded = normalized.length === 3
        ? normalized.split('').map((part) => part + part).join('')
        : normalized
      if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
        throw new Error('INVALID_HEX_COLOR')
      }
      return [
        parseInt(expanded.slice(0, 2), 16),
        parseInt(expanded.slice(2, 4), 16),
        parseInt(expanded.slice(4, 6), 16),
      ]
    }

    /**
     * 배경: 단일 원화소는 압축 노이즈 한 점을 키 전체의 대표색으로 오인할 수 있어요.
     * 설계 의도: 1×1 또는 3×3 원화소 영역에서 유효 Alpha 화소만 산술평균해 안정적인 후보색을 만들어요.
     * 핵심 제약: 중심이 이미지 밖이면 null을 반환하고, 가장자리에서는 실제 존재하는 화소만 사용해요.
     */
    function sampleAverageColor(data, width, height, centerX, centerY, sampleSize) {
      const size = Number(sampleSize)
      if (size !== 1 && size !== 3) throw new Error('INVALID_SAMPLE_SIZE')
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
        throw new Error('INVALID_SAMPLE_DIMENSIONS')
      }
      if (!data || data.length < width * height * 4) throw new Error('INVALID_SAMPLE_DATA')
      const x = Math.floor(Number(centerX))
      const y = Math.floor(Number(centerY))
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= width || y >= height) {
        return null
      }
      const radius = (size - 1) / 2
      const sums = [0, 0, 0]
      let count = 0
      for (let sampleY = Math.max(0, y - radius); sampleY <= Math.min(height - 1, y + radius); sampleY += 1) {
        for (let sampleX = Math.max(0, x - radius); sampleX <= Math.min(width - 1, x + radius); sampleX += 1) {
          const offset = (sampleY * width + sampleX) * 4
          if (data[offset + 3] === 0) continue
          sums[0] += data[offset]
          sums[1] += data[offset + 1]
          sums[2] += data[offset + 2]
          count += 1
        }
      }
      if (count === 0) return null
      return sums.map((sum) => Math.round(sum / count))
    }

    /**
     * 배경: 두 번째 관측 배경은 원본 키 색과 인물 팔레트에서 멀어야 Alpha 방정식이 안정적이에요.
     * 설계 의도: 고정된 고채도 후보 중 현재 전경·배경 표본과의 최소 RGB 거리가 가장 큰 색을 골라요.
     * 핵심 제약: 후보 집합은 결정론적이며 사용자 그림의 의미나 인물 속성을 추론하지 않아요.
     */
    function chooseObservationBackground(input, keyed, width, height, keyColors) {
      if (!input || !keyed || input.length !== width * height * 4 || keyed.length !== input.length) {
        throw new Error('OBSERVATION_PALETTE_SIZE_MISMATCH')
      }
      const candidates = [
        [126, 32, 255],
        [0, 198, 255],
        [255, 32, 128],
        [255, 184, 0],
        [0, 214, 88],
      ]
      const palette = Array.isArray(keyColors)
        ? keyColors.filter((color) => Array.isArray(color) && color.length >= 3).map((color) => color.slice(0, 3))
        : []
      const count = width * height
      const stride = Math.max(1, Math.floor(Math.sqrt(count / 1200)))
      for (let index = 0; index < count; index += stride) {
        const offset = index * 4
        if (keyed[offset + 3] < 235) continue
        palette.push([input[offset], input[offset + 1], input[offset + 2]])
      }
      let best = candidates[0]
      let bestScore = -1
      for (const candidate of candidates) {
        const nearest = palette.length > 0
          ? Math.min(...palette.map((color) => rgbDistance(candidate, color)))
          : 255
        if (nearest > bestScore) {
          best = candidate
          bestScore = nearest
        }
      }
      return { color: best.slice(), score: bestScore }
    }

    /**
     * 배경: Image 2는 배경과 미확정 반투명 띠만 편집해야 불투명 인물의 재그림을 줄일 수 있어요.
     * 설계 의도: 단일 키 결과의 낮은 Alpha를 편집 영역으로 잡고 제한 반경만 안쪽으로 확장해 PNG 마스크를 만들어요.
     * 핵심 제약: 출력은 흰색 RGBA이며 Alpha 0이 편집 영역, 255가 보존 영역이에요.
     */
    function createObservationMask(keyed, width, height, dilationRadius) {
      if (!keyed || keyed.length !== width * height * 4) {
        throw new Error('OBSERVATION_MASK_SIZE_MISMATCH')
      }
      const radius = clamp(Math.round(Number(dilationRadius) || 6), 0, 16)
      const count = width * height
      const unseen = 255
      const distance = new Uint8Array(count)
      distance.fill(unseen)
      const queue = new Int32Array(count)
      let read = 0
      let write = 0
      for (let index = 0; index < count; index += 1) {
        if (keyed[index * 4 + 3] >= 250) continue
        distance[index] = 0
        queue[write] = index
        write += 1
      }

      function spread(index, neighbor) {
        if (neighbor < 0 || neighbor >= count || distance[neighbor] !== unseen) return
        const next = distance[index] + 1
        if (next > radius) return
        distance[neighbor] = next
        queue[write] = neighbor
        write += 1
      }

      while (read < write) {
        const index = queue[read]
        read += 1
        if (distance[index] >= radius) continue
        const x = index % width
        if (x > 0) spread(index, index - 1)
        if (x + 1 < width) spread(index, index + 1)
        if (index >= width) spread(index, index - width)
        if (index + width < count) spread(index, index + width)
      }

      const mask = new Uint8ClampedArray(count * 4)
      let editable = 0
      for (let index = 0; index < count; index += 1) {
        const offset = index * 4
        const isEditable = distance[index] !== unseen
        mask[offset] = 255
        mask[offset + 1] = 255
        mask[offset + 2] = 255
        mask[offset + 3] = isEditable ? 0 : 255
        if (isEditable) editable += 1
      }
      return { data: mask, editableRatio: editable / Math.max(1, count) }
    }

    /**
     * 배경: 프롬프트의 목표색과 실제 생성 배경은 조명·모델 편차 때문에 다를 수 있어요.
     * 설계 의도: 생성 이미지 테두리 중앙값 주변의 지지율과 색 퍼짐을 재서 실제 배경색과 균일도를 판정해요.
     * 핵심 제약: 요청 색은 진단에만 쓰고 Alpha 계산에는 실측 color만 사용해요.
     */
    function measureSolidBackground(data, width, height, requestedColor) {
      if (!data || data.length !== width * height * 4) {
        throw new Error('OBSERVATION_BACKGROUND_SIZE_MISMATCH')
      }
      const samples = collectBorderSamples(data, width, height)
      if (samples.length < 8) {
        return { color: [0, 0, 0], spread: Infinity, coverage: 0, requestedDistance: Infinity, reliable: false }
      }
      const color = [
        Math.round(quantile(samples.map((sample) => sample.r), 0.5)),
        Math.round(quantile(samples.map((sample) => sample.g), 0.5)),
        Math.round(quantile(samples.map((sample) => sample.b), 0.5)),
      ]
      const distances = samples.map((sample) => rgbDistance([sample.r, sample.g, sample.b], color))
      const supported = distances.filter((distance) => distance <= 42)
      const coverage = supported.length / samples.length
      const spread = supported.length > 0 ? quantile(supported, 0.9) : Infinity
      const requestedDistance = Array.isArray(requestedColor)
        ? rgbDistance(color, requestedColor)
        : 0
      return {
        color,
        spread,
        coverage,
        requestedDistance,
        reliable: coverage >= 0.72 && spread <= 18 && requestedDistance <= 72,
      }
    }

    /**
     * 배경: 생성된 두 번째 관측은 한두 화소 이동·미세 확대·회전할 수 있어 바로 차분할 수 없어요.
     * 설계 의도: 불투명 전경의 에지 표본에서 3단계 국소 탐색으로 유사 변환을 결정론적으로 맞춰요.
     * 핵심 제약: 배경·반투명 화소는 정합 점수에서 제외하고 변환 범위가 큰 결과는 실패로 닫아요.
     */
    function registerObservation(source, keyed, observation, width, height) {
      const count = width * height
      if (
        !source || !keyed || !observation
        || source.length !== count * 4
        || keyed.length !== count * 4
        || observation.length !== count * 4
      ) {
        throw new Error('OBSERVATION_REGISTRATION_SIZE_MISMATCH')
      }
      const points = []
      const stride = Math.max(1, Math.floor(Math.sqrt(count / 6000)))
      for (let y = 1; y < height - 1; y += stride) {
        for (let x = 1; x < width - 1; x += stride) {
          const index = y * width + x
          const offset = index * 4
          if (keyed[offset + 3] < 245) continue
          const left = offset - 4
          const right = offset + 4
          const up = offset - width * 4
          const down = offset + width * 4
          const gx = Math.abs(source[right] - source[left])
            + Math.abs(source[right + 1] - source[left + 1])
            + Math.abs(source[right + 2] - source[left + 2])
          const gy = Math.abs(source[down] - source[up])
            + Math.abs(source[down + 1] - source[up + 1])
            + Math.abs(source[down + 2] - source[up + 2])
          if (gx + gy < 72) continue
          points.push({ x, y, rgb: [source[offset], source[offset + 1], source[offset + 2]] })
        }
      }
      if (points.length < 24) {
        return {
          dx: 0, dy: 0, scale: 1, rotation: 0,
          score: 1, overlap: 0, sampleCount: points.length, reliable: false,
        }
      }
      const sampled = points.length > 2800
        ? points.filter((_, index) => index % Math.ceil(points.length / 2800) === 0)
        : points
      const centerX = (width - 1) / 2
      const centerY = (height - 1) / 2

      function evaluate(transform) {
        const radians = transform.rotation * Math.PI / 180
        const cosine = Math.cos(radians)
        const sine = Math.sin(radians)
        let total = 0
        let used = 0
        for (const point of sampled) {
          const relativeX = point.x - centerX
          const relativeY = point.y - centerY
          const x = Math.round(
            centerX + transform.scale * (cosine * relativeX - sine * relativeY) + transform.dx
          )
          const y = Math.round(
            centerY + transform.scale * (sine * relativeX + cosine * relativeY) + transform.dy
          )
          if (x < 0 || y < 0 || x >= width || y >= height) continue
          const offset = (y * width + x) * 4
          const difference = (
            Math.abs(point.rgb[0] - observation[offset])
            + Math.abs(point.rgb[1] - observation[offset + 1])
            + Math.abs(point.rgb[2] - observation[offset + 2])
          ) / (3 * 255)
          total += Math.min(0.45, difference)
          used += 1
        }
        const overlap = used / sampled.length
        return {
          score: used > 0 ? total / used + (1 - overlap) * 0.5 : 1,
          overlap,
        }
      }

      let current = { dx: 0, dy: 0, scale: 1, rotation: 0 }
      const levels = [
        { translation: 12, scale: 0.025, rotation: 1.5 },
        { translation: 4, scale: 0.008, rotation: 0.5 },
        { translation: 1, scale: 0.002, rotation: 0.15 },
      ]
      let currentResult = evaluate(current)
      for (const level of levels) {
        let best = current
        let bestResult = currentResult
        for (const dxStep of [-1, 0, 1]) {
          for (const dyStep of [-1, 0, 1]) {
            for (const scaleStep of [-1, 0, 1]) {
              for (const rotationStep of [-1, 0, 1]) {
                const candidate = {
                  dx: current.dx + dxStep * level.translation,
                  dy: current.dy + dyStep * level.translation,
                  scale: current.scale + scaleStep * level.scale,
                  rotation: current.rotation + rotationStep * level.rotation,
                }
                const result = evaluate(candidate)
                if (result.score < bestResult.score) {
                  best = candidate
                  bestResult = result
                }
              }
            }
          }
        }
        current = best
        currentResult = bestResult
      }
      return Object.assign({}, current, currentResult, {
        sampleCount: sampled.length,
        reliable: (
          currentResult.score <= 0.26
          && currentResult.overlap >= 0.92
          && Math.abs(current.dx) <= 18
          && Math.abs(current.dy) <= 18
          && current.scale >= 0.955
          && current.scale <= 1.045
          && Math.abs(current.rotation) <= 2.25
        ),
      })
    }

    /**
     * 배경: 정합 변환 뒤 원본 좌표에서 두 번째 관측의 RGB를 연속적으로 읽어야 계단 잔차를 줄일 수 있어요.
     * 설계 의도: 중심 기준 유사 변환과 bilinear 표본을 한 함수에 모아요.
     * 핵심 제약: 화면 밖 좌표는 null로 반환해 해당 화소를 단일 결과로 되돌려요.
     */
    function sampleRegisteredRgb(data, width, height, x, y, transform) {
      const centerX = (width - 1) / 2
      const centerY = (height - 1) / 2
      const radians = transform.rotation * Math.PI / 180
      const cosine = Math.cos(radians)
      const sine = Math.sin(radians)
      const relativeX = x - centerX
      const relativeY = y - centerY
      const targetX = centerX + transform.scale * (
        cosine * relativeX - sine * relativeY
      ) + transform.dx
      const targetY = centerY + transform.scale * (
        sine * relativeX + cosine * relativeY
      ) + transform.dy
      if (targetX < 0 || targetY < 0 || targetX > width - 1 || targetY > height - 1) {
        return null
      }
      const x0 = Math.floor(targetX)
      const y0 = Math.floor(targetY)
      const x1 = Math.min(width - 1, x0 + 1)
      const y1 = Math.min(height - 1, y0 + 1)
      const mixX = targetX - x0
      const mixY = targetY - y0
      const rgb = [0, 0, 0]
      for (let channel = 0; channel < 3; channel += 1) {
        const top = data[(y0 * width + x0) * 4 + channel] * (1 - mixX)
          + data[(y0 * width + x1) * 4 + channel] * mixX
        const bottom = data[(y1 * width + x0) * 4 + channel] * (1 - mixX)
          + data[(y1 * width + x1) * 4 + channel] * mixX
        rgb[channel] = top * (1 - mixY) + bottom * mixY
      }
      return rgb
    }

    /**
     * 배경: Alpha를 낮게 추정하면 원본 배경을 과도하게 빼서 복원 전경이 색역 밖으로 밀려요.
     * 설계 의도: 복원 전경 RGB가 0~255 안에 존재할 수 있는 최소 Alpha를 채널별로 계산해 강제해요.
     * 핵심 제약: 이 하한은 색을 미화하지 않고 물리적으로 불가능한 해만 제거해요.
     */
    function physicalAlphaFloor(color, background) {
      let floor = 0
      for (let channel = 0; channel < 3; channel += 1) {
        if (background[channel] > 0) {
          floor = Math.max(floor, 1 - color[channel] / background[channel])
        }
        if (background[channel] < 255) {
          floor = Math.max(
            floor,
            (color[channel] - background[channel]) / (255 - background[channel]),
          )
        }
      }
      return clamp(floor, 0, 1)
    }

    /**
     * 배경: 밝은 흰 천에서 Alpha가 실제보다 낮으면 녹색 원본을 역산할 때 빨강·파랑이 먼저
     * 255에 닿아 洋红 전경색이 만들어져요. 2026-09-02 삼중 배경 실험에서 확인한 실패예요.
     * 설계 의도: 밝은 반투명 후보에서만 Alpha를 위로 이분 탐색해 보색 초과를 허용 범위로 돌려요.
     * 핵심 제약: 어두운 머리카락과 고유색 전경에는 적용하지 않으며 원본 합성식은 계속 지켜요.
     * 논문 정본화 뒤에는 결합 최소제곱(solveJointAlpha)이 같은 문제를 잔차로 처리하므로
     * 주 경로에서 호출하지 않고, 단일 관측 경로의 참고 구현으로만 보존해요.
     */
    function stabilizeBrightComplementAlpha(color, background, initialAlpha) {
      function recover(alpha) {
        const foreground = [0, 0, 0]
        for (let channel = 0; channel < 3; channel += 1) {
          foreground[channel] = clamp(
            (color[channel] - (1 - alpha) * background[channel]) / alpha,
            0,
            255,
          )
        }
        return foreground
      }
      const initialForeground = recover(initialAlpha)
      const luminance = (
        initialForeground[0] * 0.2126
        + initialForeground[1] * 0.7152
        + initialForeground[2] * 0.0722
      )
      const complementExcess = (
        Math.min(initialForeground[0], initialForeground[2]) - initialForeground[1]
      )
      // 진짜 洋红 실패는 복원 채널이 물리 하한에 눌려 255 경계에 붙어 있어요. 경계에서
      // 떨어진 채널 구성은 정당한 난색·한색 흰색이므로 Alpha를 건드리지 않아요.
      const boundaryPinned = Math.max(initialForeground[0], initialForeground[2]) >= 254
      if (
        luminance < 145
        || complementExcess <= 3
        || initialAlpha >= 0.985
        || !boundaryPinned
      ) {
        return initialAlpha
      }
      let low = initialAlpha
      let high = 1
      for (let iteration = 0; iteration < 12; iteration += 1) {
        const middle = (low + high) / 2
        const foreground = recover(middle)
        if (Math.min(foreground[0], foreground[2]) - foreground[1] > 3) {
          low = middle
        } else {
          high = middle
        }
      }
      return high
    }

    /**
     * 배경: 배경색마다 포화되는 채널이 달라 관측 전경색의 평균은 한 장의 색 오염에 끌려가요.
     * 설계 의도: 세 값의 채널별 중앙값으로 단일 관측 이상치를 버려요.
     * 핵심 제약: 입력은 정확히 세 값이며 정렬 없이 비교만으로 가운데 값을 반환해요.
     */
    function medianOfThree(first, second, third) {
      if (first > second) {
        if (second > third) return second
        return first > third ? third : first
      }
      if (first > third) return first
      return second > third ? third : second
    }

    /**
     * 배경: 생성 관측 두 장이 함께 투과를 과장하면 쌍 차분만으로 Alpha 가 0 근처로 풀려
     * 원본에 보이는 얇은 천이 통째로 사라져요(논문 그림 4 왼쪽).
     * 설계 의도: 원본을 가중치가 더 큰 관측 방정식으로 넣고, 세 관측 잔차가 가장 작은
     * Alpha 를 격자 탐색으로 골라도요. Alpha 가 0 이면 원본 예측이 순수 배경색이므로
     * 원본 화소가 배경에서 멀수록 Alpha 가 위로 밀려요.
     * 핵심 제약: 전경색은 0~255 로 잘라 물리적으로 불가능한 해를 잔차에 반영해요.
     * 생성 관측이 원본과 싸울 때는 가중치 때문에 원본이 이겨요.
     */
    function solveJointAlpha(observations, backgrounds, weights) {
      const weightSum = weights.reduce((sum, value) => sum + value, 0)
      let bestAlpha = 1
      let bestResidual = Infinity
      let bestForeground = [0, 0, 0]
      for (let step = 2; step <= 199; step += 1) {
        const alpha = step / 200
        const foreground = [0, 1, 2].map((channel) => {
          let accumulated = 0
          for (let view = 0; view < observations.length; view += 1) {
            accumulated += weights[view] * (
              observations[view][channel] - (1 - alpha) * backgrounds[view][channel]
            )
          }
          return clamp(accumulated / (alpha * weightSum), 0, 255)
        })
        let residual = 0
        for (let view = 0; view < observations.length; view += 1) {
          for (let channel = 0; channel < 3; channel += 1) {
            const predicted = alpha * foreground[channel]
              + (1 - alpha) * backgrounds[view][channel]
            residual += weights[view] * (observations[view][channel] - predicted) ** 2
          }
        }
        if (residual < bestResidual) {
          bestResidual = residual
          bestAlpha = alpha
          bestForeground = foreground
        }
      }
      return { alpha: bestAlpha, foreground: bestForeground, residual: bestResidual }
    }

    /**
     * 배경: 동일 전경을 알려진 배경 위에서 추가 관측하면 C1-C2=(1-Alpha)(B1-B2)로 Alpha를 풀 수
     * 있고, 관측이 두 장이면 독립 추정의 일치도가 생성 모델 재그림에 대한 방어선이 돼요.
     * 설계 의도: 관측 1~2장을 같은 정합·잔차 게이트로 검증하고, 물리적 Alpha 하한·기선
     * 재기록·밝기 게이트 이웃 평활·관측 간 중앙값 전경색까지 논문의 한 경로로 융합해요.
     * Alpha 자체는 쌍 차분이 아니라 원본을 포함한 결합 최소제곱으로 정해요(논문 3.4).
     * 핵심 제약: 게이트를 통과한 화소는 해를 그대로 기록하고 단일 키 결과와 혼합하지 않아요.
     * 저신뢰 화소는 기선 재기록 결과(원본 역산)를 유지하고, 관측이 1장일 때 최종 전경 RGB는
     * 원본 관측에서만 역산해요. 중앙값은 관측 2장이 모두 표본을 줄 때만 써요.
     */
    function solveObservationSet(source, keyed, observations, width, height) {
      const firstBackground = measureSolidBackground(source, width, height)
      const evaluated = (observations || []).map(function evaluateObservation(entry) {
        const background = measureSolidBackground(
          entry.data,
          width,
          height,
          entry.requestedColor,
        )
        const registration = registerObservation(source, keyed, entry.data, width, height)
        const backgroundDelta = rgbDistance(firstBackground.color, background.color)
        return {
          data: entry.data,
          background,
          registration,
          backgroundDelta,
          usable: background.reliable && backgroundDelta >= 82 && registration.reliable,
        }
      })
      const usable = evaluated.filter(function keepUsable(entry) { return entry.usable })
      const output = new Uint8ClampedArray(keyed)
      const count = width * height
      const primary = evaluated[0] || null
      const observationSummaries = evaluated.map(function summarizeObservation(entry) {
        return {
          background: entry.background,
          registration: entry.registration,
          backgroundDelta: entry.backgroundDelta,
          usable: entry.usable,
        }
      })
      if (firstBackground.coverage < 0.55 || usable.length === 0) {
        return {
          data: output,
          diagnostics: {
            valid: false,
            reason: primary && !primary.background.reliable
              ? 'SECOND_BACKGROUND_INVALID'
              : primary && primary.backgroundDelta < 82
                ? 'BACKGROUND_DELTA_TOO_SMALL'
                : primary && !primary.registration.reliable
                  ? 'REGISTRATION_FAILED'
                  : 'FIRST_BACKGROUND_INVALID',
            firstBackground,
            secondBackground: primary ? primary.background : null,
            backgroundDelta: primary ? primary.backgroundDelta : 0,
            registration: primary ? primary.registration : null,
            observations: observationSummaries,
            observationCount: 0,
            appliedRatio: 0,
            fallbackRatio: 1,
            meanConfidence: 0,
          },
        }
      }

      const solvers = usable.map(function prepareSolver(entry) {
        const delta = [
          firstBackground.color[0] - entry.background.color[0],
          firstBackground.color[1] - entry.background.color[1],
          firstBackground.color[2] - entry.background.color[2],
        ]
        return {
          data: entry.data,
          background: entry.background.color,
          registration: entry.registration,
          delta,
          denominator: Math.max(1, delta[0] ** 2 + delta[1] ** 2 + delta[2] ** 2),
          registrationDecay: 1 - smoothstep(0.22, 0.36, entry.registration.score),
        }
      })
      const solvedAlpha = new Float32Array(count)
      const solvedConfidence = new Float32Array(count)
      const sourceLuminance = new Float32Array(count)
      const candidateMask = new Uint8Array(count)
      let candidate = 0
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const index = y * width + x
          const offset = index * 4
          sourceLuminance[index] = (
            source[offset] * 0.2126
            + source[offset + 1] * 0.7152
            + source[offset + 2] * 0.0722
          )
          const priorAlpha = keyed[offset + 3] / 255
          if (priorAlpha <= 0.01) continue
          const first = [source[offset], source[offset + 1], source[offset + 2]]
          let weightTotal = 0
          let weightedBeta = 0
          let weightedConfidence = 0
          let betaMin = Infinity
          let betaMax = -Infinity
          let sampledCount = 0
          const jointViews = [first]
          const jointBackgrounds = [firstBackground.color]
          const jointWeights = [2]
          for (const solver of solvers) {
            const second = sampleRegisteredRgb(
              solver.data, width, height, x, y, solver.registration,
            )
            if (!second) continue
            jointViews.push(second)
            jointBackgrounds.push(solver.background)
            jointWeights.push(1)
            const observedDelta = [
              first[0] - second[0],
              first[1] - second[1],
              first[2] - second[2],
            ]
            const backgroundRatio = clamp(
              (
                observedDelta[0] * solver.delta[0]
                + observedDelta[1] * solver.delta[1]
                + observedDelta[2] * solver.delta[2]
              ) / solver.denominator,
              0,
              1,
            )
            const residual = Math.sqrt(
              (
                (observedDelta[0] - backgroundRatio * solver.delta[0]) ** 2
                + (observedDelta[1] - backgroundRatio * solver.delta[1]) ** 2
                + (observedDelta[2] - backgroundRatio * solver.delta[2]) ** 2
              ) / 3
            )
            const alphaCandidate = 1 - backgroundRatio
            let foregroundResidual = 0
            if (alphaCandidate > 0.02) {
              let residualSquares = 0
              for (let channel = 0; channel < 3; channel += 1) {
                const foregroundOne = (
                  first[channel] - backgroundRatio * firstBackground.color[channel]
                ) / alphaCandidate
                const foregroundTwo = (
                  second[channel] - backgroundRatio * solver.background[channel]
                ) / alphaCandidate
                residualSquares += (foregroundOne - foregroundTwo) ** 2
              }
              foregroundResidual = Math.sqrt(residualSquares / 3)
            }
            const residualConfidence = 1 - smoothstep(5, 22, residual)
            const foregroundConfidence = 1 - smoothstep(12, 52, foregroundResidual)
            const observationConfidence = (
              residualConfidence * foregroundConfidence * solver.registrationDecay
            )
            sampledCount += 1
            weightTotal += observationConfidence
            weightedBeta += backgroundRatio * observationConfidence
            weightedConfidence += observationConfidence * observationConfidence
            betaMin = Math.min(betaMin, backgroundRatio)
            betaMax = Math.max(betaMax, backgroundRatio)
          }
          if (sampledCount === 0) continue
          const combinedBeta = weightTotal > 0
            ? weightedBeta / weightTotal
            : (betaMin + betaMax) / 2
          const pairAlpha = 1 - combinedBeta
          // 투과가 거의 없는 화소는 사실상 불투명이므로 후보에서 제외해 몸통 침식을 막아요.
          if (combinedBeta < 0.02 || pairAlpha <= 0.02) continue
          const opaquePrior = priorAlpha >= 0.995
          const agreement = sampledCount >= 2 ? betaMax - betaMin : 0
          // 단일 키가 내부 얇은 천을 불투명하게 보호해도, 관측의 배경 방향 차분이
          // 충분하고 관측끼리 일치하면 실제 반투명 후보로 다시 열어요.
          // 불투명 전경의 미세 재그림(관측 간 불일치)은 제외해요.
          if (opaquePrior && (combinedBeta < 0.035 || agreement > 0.18)) continue
          // 게이트는 쌍 차분을 쓰고, 실제 Alpha 는 원본을 포함한 결합 최소제곱으로 정해요.
          const joint = solveJointAlpha(jointViews, jointBackgrounds, jointWeights)
          const alpha = joint.alpha
          const agreementFactor = 1 - Math.min(1, agreement / 0.28)
          const observationConfidence = weightTotal > 0
            ? weightedConfidence / weightTotal
            : 0
          const priorConfidence = opaquePrior
            ? 1 - smoothstep(0.92, 0.985, alpha)
            : 1 - smoothstep(0.5, 0.86, Math.abs(alpha - priorAlpha))
          const confidence = clamp(
            observationConfidence * priorConfidence * agreementFactor,
            0,
            1,
          )
          // 논문 3.4 의 후보 게이트: 신뢰도가 바닥이면 이 화소는 융합에 참여하지 않아요.
          if (confidence < 0.08) continue
          candidate += 1
          candidateMask[index] = 1
          solvedAlpha[index] = alpha
          solvedConfidence[index] = confidence
        }
      }

      // 논문 3.3 기선 재기록: 관측이 하나라도 유효하면, 단일 키 결과의 반투명 화소를
      // 원본 합성식에서 다시 역산해요. despill 이 녹색 채널만 낮춰 만든 상대적 마젠타
      // 경계색이 융합 전 기선에서부터 사라지고, 물리적 Alpha 하한이 불가능한 해를 막아요.
      // 불투명 화소는 원본 RGB 를 복원하고 후보 화소는 다음 단계가 다시 덮어써요.
      for (let index = 0; index < count; index += 1) {
        const offset = index * 4
        const priorAlpha = keyed[offset + 3] / 255
        if (priorAlpha <= 0.01) continue
        const first = [source[offset], source[offset + 1], source[offset + 2]]
        if (priorAlpha >= 0.995) {
          output[offset] = first[0]
          output[offset + 1] = first[1]
          output[offset + 2] = first[2]
          continue
        }
        const baselineAlpha = Math.min(1, Math.max(
          priorAlpha,
          physicalAlphaFloor(first, firstBackground.color),
        ))
        for (let channel = 0; channel < 3; channel += 1) {
          output[offset + channel] = Math.round(clamp(
            (
              first[channel] - (1 - baselineAlpha) * firstBackground.color[channel]
            ) / baselineAlpha,
            0,
            255,
          ))
        }
        output[offset + 3] = Math.round(baselineAlpha * 255)
      }

      let applied = 0
      let confidenceTotal = 0
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const index = y * width + x
          if (candidateMask[index] === 0) continue
          const alphaSolved = solvedAlpha[index]
          const baseConfidence = solvedConfidence[index]
          let supportTotal = 0
          let supportCount = 0
          for (let offsetY = -2; offsetY <= 2; offsetY += 1) {
            const neighborY = y + offsetY
            if (neighborY < 0 || neighborY >= height) continue
            for (let offsetX = -2; offsetX <= 2; offsetX += 1) {
              if (offsetX === 0 && offsetY === 0) continue
              const neighborX = x + offsetX
              if (neighborX < 0 || neighborX >= width) continue
              const neighborIndex = neighborY * width + neighborX
              if (
                candidateMask[neighborIndex] === 0
                || solvedConfidence[neighborIndex] < 0.36
                || Math.abs(solvedAlpha[neighborIndex] - alphaSolved) > 0.14
              ) continue
              supportTotal += solvedConfidence[neighborIndex]
              supportCount += 1
            }
          }
          const support = supportCount >= 3 ? supportTotal / supportCount : 0
          const confidence = Math.max(
            baseConfidence,
            Math.min(0.95, baseConfidence + support * 0.35),
          )
          confidenceTotal += confidence

          // 밝기 게이트 이웃 평활: 같은 밝기의 얇은 천 후보만 모아 β 파편을 없애요.
          // 지지 후보가 4개 미만이면 이 화소는 신뢰하지 않고 단일 키 결과를 유지해요.
          const luminanceHere = sourceLuminance[index]
          let smoothWeight = 0
          let smoothBeta = 0
          let smoothCount = 0
          for (let offsetY = -5; offsetY <= 5; offsetY += 1) {
            const neighborY = y + offsetY
            if (neighborY < 0 || neighborY >= height) continue
            for (let offsetX = -5; offsetX <= 5; offsetX += 1) {
              const neighborX = x + offsetX
              if (neighborX < 0 || neighborX >= width) continue
              const neighborIndex = neighborY * width + neighborX
              if (candidateMask[neighborIndex] === 0) continue
              if (Math.abs(sourceLuminance[neighborIndex] - luminanceHere) > 22) continue
              const distanceSquared = offsetX * offsetX + offsetY * offsetY
              const weight = solvedConfidence[neighborIndex] / (1 + distanceSquared * 0.18)
              smoothBeta += (1 - solvedAlpha[neighborIndex]) * weight
              smoothWeight += weight
              smoothCount += 1
            }
          }
          if (smoothCount < 4 || smoothWeight <= 0) continue
          const beta = (1 - alphaSolved) * 0.3 + (smoothBeta / smoothWeight) * 0.7

          const offset = index * 4
          const first = [source[offset], source[offset + 1], source[offset + 2]]
          // 물리 하한은 원본 관측에서만 계산해요. 생성 관측의 국소 재그림이 하한을 통해
          // Alpha 를 위로 밀면 실제보다 불투명해져요(논문 3.3).
          const alphaFloor = physicalAlphaFloor(first, firstBackground.color)
          const observationSamples = []
          for (const solver of solvers) {
            const second = sampleRegisteredRgb(
              solver.data, width, height, x, y, solver.registration,
            )
            if (!second) continue
            observationSamples.push({ rgb: second, background: solver.background })
          }
          // 결합 최소제곱이 보색 초과를 잔차로 이미 처리하므로, 논문이 참고 구현으로만
          // 남긴 밝은 보색 안정화는 주 경로에서 더 이상 호출하지 않아요.
          const alpha = Math.min(1, Math.max(1 - beta, alphaFloor))
          if (alpha >= 0.985 || alpha <= 0.02) continue

          for (let channel = 0; channel < 3; channel += 1) {
            const sourceForeground = (
              first[channel] - (1 - alpha) * firstBackground.color[channel]
            ) / alpha
            // 관측 2장이 모두 표본을 줄 때만 중앙값으로 단일 관측 색 오염을 걸러요.
            // 그 외에는 원본 관측만 최종 전경 RGB 권위를 가져요.
            const solvedForeground = observationSamples.length >= 2
              ? medianOfThree(
                sourceForeground,
                (
                  observationSamples[0].rgb[channel]
                  - (1 - alpha) * observationSamples[0].background[channel]
                ) / alpha,
                (
                  observationSamples[1].rgb[channel]
                  - (1 - alpha) * observationSamples[1].background[channel]
                ) / alpha,
              )
              : sourceForeground
            output[offset + channel] = Math.round(clamp(solvedForeground, 0, 255))
          }
          // 게이트를 모두 통과한 화소는 논문과 같이 해를 그대로 기록해요. 신뢰도 비례
          // 혼합은 단일 키의 녹색 잔사를 결과에 섞어 논문 결과를 재현하지 못하게 했어요.
          output[offset + 3] = Math.round(clamp(alpha, 0, 1) * 255)
          applied += 1
        }
      }
      const worstRegistration = usable.reduce(function pickWorst(current, entry) {
        return entry.registration.score > current.registration.score ? entry : current
      }, usable[0])
      return {
        data: output,
        diagnostics: {
          valid: applied > 0,
          reason: applied > 0 ? 'OK' : 'NO_TRUSTED_PIXELS',
          firstBackground,
          secondBackground: usable[0].background,
          backgroundDelta: Math.min.apply(null, usable.map(function readDelta(entry) {
            return entry.backgroundDelta
          })),
          registration: worstRegistration.registration,
          observations: observationSummaries,
          observationCount: usable.length,
          appliedRatio: applied / Math.max(1, count),
          fallbackRatio: 1 - applied / Math.max(1, candidate),
          meanConfidence: confidenceTotal / Math.max(1, candidate),
        },
      }
    }

    /**
     * 배경: 기존 회귀와 Worker 계약은 관측 한 장의 이중 배경 서명을 사용해요.
     * 설계 의도: 관측 집합 해법의 한 장짜리 어댑터로 유지해 두 벌 구현을 만들지 않아요.
     * 핵심 제약: 진단 형식은 관측 집합 해법과 동일해요.
     */
    function solveDualObservation(source, keyed, observation, width, height, requestedColor) {
      return solveObservationSet(
        source,
        keyed,
        [{ data: observation, requestedColor }],
        width,
        height,
      )
    }

    /**
     * 배경: Worker는 단일 키 처리와 다중 관측 융합을 같은 원본·옵션에서 재현해야 해요.
     * 설계 의도: 단일 결과를 먼저 계산한 뒤 관측 집합(1~2장)을 검증·융합하는 순수 진입점을 제공해요.
     * 핵심 제약: 모든 입력은 같은 크기의 RGBA이며 실패 관측은 단일 결과로 명시적으로 되돌아가요.
     */
    function processObservationSet(
      input,
      observations,
      width,
      height,
      requestedOptions,
      onProgress,
    ) {
      const progress = typeof onProgress === 'function' ? onProgress : function noop() {}
      const single = processImageData(
        input,
        width,
        height,
        requestedOptions,
        function singleProgress(value, phase) {
          progress(value * 0.45, phase)
        },
      )
      progress(0.5, 'registration')
      const solved = solveObservationSet(
        input,
        single.data,
        observations,
        width,
        height,
      )
      progress(1, 'dual-complete')
      return {
        data: solved.data,
        analysis: single.analysis,
        metrics: Object.assign({}, single.metrics, {
          dualAppliedRatio: solved.diagnostics.appliedRatio,
          dualFallbackRatio: solved.diagnostics.fallbackRatio,
          dualMeanConfidence: solved.diagnostics.meanConfidence,
        }),
        diagnostics: solved.diagnostics,
      }
    }

    /**
     * 배경: 기존 회귀와 문서는 관측 한 장의 processDualObservation 서명을 참조해요.
     * 설계 의도: 관측 집합 진입점의 한 장짜리 어댑터로 유지해 호출부 이관을 강제하지 않아요.
     * 핵심 제약: 반환 구조는 processObservationSet과 동일해요.
     */
    function processDualObservation(
      input,
      observation,
      width,
      height,
      requestedOptions,
      requestedColor,
      onProgress,
    ) {
      return processObservationSet(
        input,
        [{ data: observation, requestedColor }],
        width,
        height,
        requestedOptions,
        onProgress,
      )
    }

    return {
      MODES: MODES.slice(),
      AUTO_MAX_KEYS,
      MAX_KEYS,
      DEFAULT_OPTIONS,
      analyzeBackground,
      clusterKeyColors,
      modeFromColor,
      normalizeKeys,
      processImageData,
      refineAutoKeys,
      buildBackgroundPlate,
      plateAlphaFloor,
      unmixAgainstBackground,
      rgbToHex,
      hexToRgb,
      sampleAverageColor,
      chooseObservationBackground,
      createObservationMask,
      measureSolidBackground,
      registerObservation,
      physicalAlphaFloor,
      stabilizeBrightComplementAlpha,
      medianOfThree,
      solveJointAlpha,
      solveObservationSet,
      solveDualObservation,
      processObservationSet,
      processDualObservation,
    }
  }

  const api = createChromaCore()

  /**
   * 배경: file://에서 외부 Worker 파일을 직접 열면 브라우저 보안 정책이 로컬 URL을 거부할 수 있어요.
   * 설계 의도: 독립 팩터리의 실제 소스를 반환해 호출자가 Blob Worker를 만들 수 있게 해요.
   * 핵심 제약: 함수 문자열은 신뢰된 로컬 코드에서만 사용하고 사용자 입력을 이어 붙이지 않아요.
   */
  api.factorySource = function factorySource() {
    return createChromaCore.toString()
  }

  root.ChromaCore = api

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  }
}(typeof self !== 'undefined' ? self : globalThis))
