# Idea2App benchmark

Started 2026-12-23. Models: openai/gpt-oss-20b, openai/gpt-oss-120b.

## App ideas

| Result | Runs | 95% range |
|---|---|---|
| Worked first time | 1 of 3 (33%) | 6%-79% |
| Worked, including after self-healing | 1 of 3 (33%) | 6%-79% |

Median per run: 55 seconds, 7,473 tokens.

| Run | Outcome | Fixes | Seconds | Tokens | Problem |
|---|---|---|---|---|---|
| saas-dashboard | first_try | 0 | 64 | 13417 |  |
| storefront | failed | 3 | 55 | 7473 | /: [plugin:vite:import-analysis] Failed to resolve import "react-icons/fa" from "src/pages/Comparison.jsx". Does the file exist? |
| link-in-bio | failed | 3 | 49 | 5804 | /: [plugin:vite:import-analysis] Failed to resolve import "react-icons/fi" from "src/components/ResponsiveNavbar.jsx". Does the file exist? |

A run works when every page opens, shows content and throws no uncaught error. This does not check that each feature behaves correctly. Pages with parameters, such as /post/:id, are not opened.
