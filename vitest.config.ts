import { defineConfig } from "vitest/config";
import { TEST_DATABASE_URL } from "./src/test/constants";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    globalSetup: ["src/test/globalSetup.ts"],
    // Testes de integração compartilham um banco. Rodar arquivos em
    // paralelo faria um truncar a tabela enquanto o outro lê.
    fileParallelism: false,
    testTimeout: 30000,
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
    },
  },
});
