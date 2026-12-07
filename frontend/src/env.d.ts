interface ImportMetaEnv {
  /** Base URL of the interlock API, e.g. https://interlock-api.onrender.com. Empty = same origin (dev proxy). */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
