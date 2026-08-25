import { execSync } from "child_process";
import { TEST_DATABASE_URL } from "./constants";

export default function setup() {
  execSync("npx prisma migrate deploy", {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "inherit",
  });
}
