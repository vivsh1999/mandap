import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import agents from "agents/vite";
import { defineConfig } from "vite";

// CF_CONFIG=test/wrangler.local.jsonc swaps Workers AI for a local stand-in Worker,
// so the app runs end to end without a Cloudflare login. No test code lives in src/.
const configPath = process.env.CF_CONFIG ?? "wrangler.jsonc";
const useStandIn = configPath !== "wrangler.jsonc";

export default defineConfig({
  plugins: [
    agents(),
    react(),
    cloudflare({
      configPath,
      auxiliaryWorkers: useStandIn ? [{ configPath: "test/stand-in-ai/wrangler.jsonc" }] : []
    })
  ]
});
