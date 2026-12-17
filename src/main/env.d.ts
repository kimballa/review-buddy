// Ambient module declarations for Vite raw imports used by the main process (bundled skill prompts).

declare module "*.md?raw" {
  const content: string;
  export default content;
}
