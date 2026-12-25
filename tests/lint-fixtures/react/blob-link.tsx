// @lint-as: src/entrypoints/dashboard/Fixture.tsx
// @expect: react/forbid-elements
export const X = ({ url }: { url: string }) => (
  <a href={url} download="dl-assistant-export.json">
    下載
  </a>
);
