// @lint-as: src/components/ExportButton.tsx
// @expect: none
export const X = ({ url }: { url: string }) => (
  <a href={url} download="dl-assistant-export.json">
    下載
  </a>
);
