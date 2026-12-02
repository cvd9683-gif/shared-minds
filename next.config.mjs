/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingIncludes: { '/api/**/*': ['./data/seeds.json', './data/user-test-takes.txt'] }
};
export default nextConfig;
