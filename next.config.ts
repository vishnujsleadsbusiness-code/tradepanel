import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // The 1-minute history is read with fs at run time (src/lib/m1store.ts), so the file tracer cannot
  // see it: ship it with the routes that read it, or the hosted site has no history.
  outputFileTracingIncludes: {
    "/api/backtest": ["./data/m1/XAUUSD/**/*", "./data/m1/GBPUSD/**/*"],
    "/api/history": ["./data/m1/XAUUSD/**/*", "./data/m1/GBPUSD/**/*"],
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
