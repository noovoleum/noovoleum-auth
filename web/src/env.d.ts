/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Commit time of the build, ISO 8601. The image build sets it (Dockerfile); empty or missing elsewhere. */
  readonly VITE_CREATED?: string
}
