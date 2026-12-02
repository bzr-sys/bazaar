/// <reference types="vite/client" />

/** The instance's links, set at build time (ARCHITECTURE → Deployment settings) */
interface ImportMetaEnv {
  readonly VITE_TERMS_URL?: string;
  readonly VITE_PRIVACY_URL?: string;
}
