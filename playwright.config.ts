import { defineConfig } from "@playwright/test";
import os from "os";
import path from "path";

export const DATA_FILE = path.join(os.tmpdir(), "paanda-e2e-entries.json");
const PORT = 3210;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 120_000,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    permissions: ["microphone"],
    launchOptions: { args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream"] },
  },
  webServer: {
    command: `npx next start -p ${PORT}`,
    port: PORT,
    reuseExistingServer: false,
    env: {
      PAANDA_DATA_FILE: DATA_FILE,
      HOUSEHOLD: "Andy,Sam",
      TIMEZONE: "Europe/London",
      APP_PASSCODE: "",
      KV_REST_API_URL: "",
      KV_REST_API_TOKEN: "",
      ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY ?? "",
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? "",
      ANTHROPIC_BASE_URL: "https://api.anthropic.com",
      NODE_USE_ENV_PROXY: "1",
    },
  },
});
