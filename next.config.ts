import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
];

const workerApiOrigin = process.env.WORKER_API_ORIGIN?.trim().replace(/\/+$/, "");
const isDemoMode = process.env.APP_MODE?.trim().toLowerCase() === "demo";
const rustEngineFlag = process.env.RUST_ENGINE_ENABLED?.trim().toLowerCase();
const useRustEngine =
  !isDemoMode && (rustEngineFlag === "true" || rustEngineFlag === "1");
const useWorkerApi = !useRustEngine && Boolean(workerApiOrigin) && !isDemoMode;

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The ckelepel connector loads its optional package at runtime through
  // createRequire + a dynamic import, so Next.js file tracing cannot discover
  // it statically. Include the package (and its runtime dependencies) in the
  // serverless trace so Vercel deployments can resolve it.
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/ckelepel-threads/**/*",
      "./node_modules/undici/**/*",
      "./node_modules/commander/**/*",
    ],
  },
  async rewrites() {
    if (useRustEngine) {
      return {
        beforeFiles: [
          {
            source: "/api/:path*",
            destination: "/api/engine?__engine_path=/api/:path*",
          },
        ],
        afterFiles: [],
        fallback: [],
      };
    }
    if (!useWorkerApi || !workerApiOrigin) return [];
    return {
      beforeFiles: [
        {
          source: "/api/:path*",
          destination: `${workerApiOrigin}/api/:path*`,
        },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async redirects() {
    return [
      // /privacy-policy is the canonical public route required by the PRD.
      // /policy stays reachable for older links, and /privacy redirects to the
      // canonical path for Meta App Review forms.
      { source: "/privacy", destination: "/privacy-policy", permanent: true },
      // Public account creation is replaced by demo requests.
      { source: "/register", destination: "/request-demo", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
