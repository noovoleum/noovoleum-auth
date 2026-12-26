/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Commit time of the build, ISO 8601. The image build sets it (Dockerfile); empty or missing elsewhere. */
  readonly VITE_CREATED?: string
}

// Markdown and MDX compile at build time (vite.config.ts) into one React component per file. The `components` prop maps
// elements to our own parts (web/src/console/dev/docs/components.tsx) for both formats.
type MDXComponents = {
  [K in keyof import("react").JSX.IntrinsicElements]?: import("react").ComponentType<import("react").JSX.IntrinsicElements[K]>
} & Record<string, import("react").ComponentType<any> | undefined>
declare module "*.md" {
  const Content: import("react").ComponentType<{ components?: MDXComponents }>
  export default Content
}
declare module "*.mdx" {
  const Content: import("react").ComponentType<{ components?: MDXComponents }>
  export default Content
}
