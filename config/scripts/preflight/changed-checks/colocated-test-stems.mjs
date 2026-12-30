// Explicit test files whose stem differs from the changed module they cover.
export const COLOCATED_TEST_STEMS = new Map([
  ['config/scripts/preflight/changed-checks/check-changed-mobile-tests.mjs', 'check-changed'],
  // The collector's rules live beside it; their fixture suite is the collector's.
  [
    'config/scripts/static-analysis/ratchets/react-compiler/mobile-module-graph.mjs',
    'check-mobile-react-compiler-hazard-ratchet'
  ],
  [
    'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-render-ownership-hazards.mjs',
    'check-mobile-react-compiler-hazard-ratchet'
  ]
])
