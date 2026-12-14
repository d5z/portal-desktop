import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    // Upstream components are tracked in react-bits/SOURCES.md.
    ignores: ['desktop/renderer/shared/components/{react-bits,react-bits-stack}/**'],
  },
  {
    files: ['desktop/{main,preload,renderer,shared}/**/*.{ts,tsx}', 'web/**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { fixStyle: 'inline-type-imports', disallowTypeAnnotations: false },
      ],
    },
  },
  {
    files: ['desktop/renderer/**/*.{ts,tsx}', 'web/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'ahooks',
              message:
                'Import the needed hook directly from ahooks/es/... to keep renderer bundles small.',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      'desktop/renderer/chat/**/*.{ts,tsx}',
      'desktop/{main,renderer}/plugins/dsh/**/*.{ts,tsx}',
      'desktop/shared/**/*.ts',
      'desktop/preload/**/*.ts',
    ],
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },
  {
    files: [
      'desktop/renderer/chat/{runtime,history}/**/*.ts',
      'desktop/shared/**/*.ts',
      'desktop/preload/**/*.ts',
    ],
    languageOptions: {
      parserOptions: { project: './tsconfig.json', tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
];
