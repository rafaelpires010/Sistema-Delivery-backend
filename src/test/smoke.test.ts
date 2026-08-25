import { describe, it, expect } from "vitest";
import { prismaTest } from "./db";

describe("infraestrutura de testes", () => {
  it("conecta no banco de TESTE, não no de desenvolvimento", async () => {
    const [{ current_database }] = await prismaTest.$queryRawUnsafe<
      { current_database: string }[]
    >("SELECT current_database()");
    expect(current_database).toBe("foxdelivery_test");
  });
});
