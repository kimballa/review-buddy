// Ambient module declarations for Vite raw imports used by core/ (bundled skill prompts).

declare module "*.md?raw" {
  const content: string;
  export default content;
}
