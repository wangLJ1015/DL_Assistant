// @lint-as: src/components/WorkLink.tsx
// @expect: react/forbid-dom-props
export const X = ({ u }: { u: string }) => (
  <a href={u} ping="https://example.com/">
    x
  </a>
);
