import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  // The same export runs at localhost root or at the GitHub Pages project URL.
  basePath: process.env.NEXT_PUBLIC_DOCS_BASE_PATH || '',
  serverExternalPackages: ['takumi-js'],
  output: process.env.NODE_ENV === 'production' ? 'export' : undefined,
  reactStrictMode: true,
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
};

export default withMDX(config);
