/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingIncludes: { '/api/**/*': ['./data/seeds.json'] }
};
export default nextConfig;
