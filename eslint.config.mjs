import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default [{
  files: ['desktop/renderer/**/*.{ts,tsx}', 'web/**/*.{ts,tsx}'],
  // Upstream components are tracked in react-bits/SOURCES.md.
  ignores: ['desktop/renderer/shared/components/{react-bits,react-bits-stack}/**'],
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
  plugins: { 'react-hooks': reactHooks },
  rules: {
    'react-hooks/rules-of-hooks': 'error',
    'react-hooks/exhaustive-deps': 'error',
    'no-restricted-imports': ['error', { paths: [{ name: 'ahooks', message: 'Import the needed hook directly from ahooks/es/... to keep renderer bundles small.' }] }],
  },
}];
