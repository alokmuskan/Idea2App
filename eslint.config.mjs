import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

const eslintConfig = [
  ...nextCoreWebVitals,
  {
    rules: {
      // Saved data is in localStorage, which can only be read after the first render.
      "react-hooks/set-state-in-effect": "off",
      // Switching projects needs a full page load, so the old WebContainer is torn down.
      "@next/next/no-location-assign-relative-destination": "off",
    },
  },
  { ignores: ["node_modules/**", ".next/**", "bench/fixture/**"] },
];

export default eslintConfig;
