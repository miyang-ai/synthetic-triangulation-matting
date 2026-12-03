export { default as chromaCore } from './chroma-core.cjs'
export {
  DEFAULT_SINGLE_KEY_OPTIONS,
  VALID_ABLATIONS,
  VALID_CANDIDATE_RULES,
  decodeRgba,
  medianThree,
  physicalAlphaFloor,
  renderFourBackdropPreview,
  sampleRegistered,
  solveJointAlpha,
  solvePair,
  solveThreeBackgroundFiles,
  solveThreeBackgroundRgba,
} from './solver.js'
export { auditEditFiles, auditEditRgba } from './audit.js'
export {
  ALL_PERTURBATIONS,
  BENCHMARK_BACKGROUNDS,
  BENCHMARK_HEIGHT,
  BENCHMARK_WIDTH,
  buildSyntheticScene,
  composeObservation,
  runSyntheticBenchmark,
  scoreSyntheticMatte,
} from './benchmark.js'
