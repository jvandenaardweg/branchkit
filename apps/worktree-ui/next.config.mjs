/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Local-only dev tool — never deployed. Keep server-only node libs external.
  serverExternalPackages: ["pg"],
  // Consume the shared worktree logic (raw TS) from the core workspace package.
  transpilePackages: ["@pg-worktrees/core"],
};

export default nextConfig;
