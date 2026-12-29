import eslint from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["lib/", "node_modules/", "image/worker.mjs"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node }
    }
  },
  {
    files: ["page/**/*.js"],
    languageOptions: {
      globals: { ...globals.browser }
    }
  },
  {
    files: ["**/*.test.ts"],
    languageOptions: {
      globals: { ...globals.vitest }
    }
  }
);
