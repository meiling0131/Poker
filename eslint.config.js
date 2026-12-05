// Lint: catches a missing import (no-undef) or a stale one (no-unused-vars) before the browser does.
const browser = Object.fromEntries(
  [
    'window',
    'document',
    'navigator',
    'localStorage',
    'sessionStorage',
    'location',
    'history',
    'console',
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'crypto',
    'btoa',
    'atob',
    'getSelection',
    'TextEncoder',
    'TextDecoder',
    'Uint8Array',
    'Uint32Array',
    'URLSearchParams',
    'matchMedia',
    'AudioContext',
    'URL',
    'WebSocket',
    'fetch',
    'performance',
    'requestAnimationFrame',
    'WebAssembly',
    'Blob',
    'Response',
    'DecompressionStream',
    'Worker',
    'self',
    'ResizeObserver',
    'devicePixelRatio',
    'getComputedStyle',
    'cancelAnimationFrame',
    'Event',
    'WebGLRenderingContext',
  ].map(n => [n, 'readonly']),
);
const node = Object.fromEntries(
  ['process', 'URL', 'structuredClone', 'Request', 'setImmediate'].map(n => [n, 'readonly']),
);
const worker = Object.fromEntries(
  [
    'WebSocketPair',
    'Response',
    'URL',
    'console',
    'setTimeout',
    'clearTimeout',
    'crypto',
    'TextEncoder',
    'Uint8Array',
  ].map(n => [n, 'readonly']),
);

export default [
  { ignores: ['js/vendor/**'] }, // three.js, bundled by tools/three/build.sh
  {
    files: ['js/**/*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: browser },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      'no-dupe-keys': 'error',
    },
  },
  {
    files: ['server/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...worker, globalThis: 'readonly' },
    },
    rules: { 'no-undef': 'error', 'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }] },
  },
  {
    files: ['tests/**/*.js', 'tools/**/*.js', 'eslint.config.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...browser, ...node } },
    rules: { 'no-undef': 'error', 'no-unused-vars': 'error' },
  },
];
