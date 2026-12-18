// ESLint flat config for the whole repo (TypeScript, Forge backend).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['node_modules/', '.forge/', 'dist/', 'coverage/', 'static/**/build/', 'frontend/.next/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      // Forge function logs are read with `forge logs`.
      'no-console': 'off',
    },
  },
);
