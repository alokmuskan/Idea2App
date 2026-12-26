# Idea2App benchmark

Started 2026-12-23. Models: openai/gpt-oss-20b, openai/gpt-oss-120b.

## App ideas

| Result | Runs | 95% range |
|---|---|---|
| Worked first time | 15 of 18 (83%) | 61%-94% |
| Worked, including after self-healing | 17 of 18 (94%) | 74%-99% |

Median per run: 53 seconds, 7,214 tokens.

Not counted: 2.

| Run | Outcome | Fixes | Seconds | Tokens | Problem |
|---|---|---|---|---|---|
| saas-dashboard | first_try | 0 | 54 | 11074 |  |
| storefront | first_try | 0 | 46 | 9568 |  |
| link-in-bio | healed | 1 | 80 | 12128 |  |
| blog | first_try | 0 | 60 | 6930 |  |
| booking | first_try | 0 | 46 | 6691 |  |
| invoices | first_try | 0 | 53 | 6086 |  |
| expense-tracker | first_try | 0 | 46 | 7497 |  |
| habit-tracker | first_try | 0 | 41 | 5607 |  |
| recipe-box | first_try | 0 | 38 | 7635 |  |
| kanban | first_try | 0 | 43 | 6022 |  |
| quiz-maker | failed | 0 | 12 | 8689 | Error: The model hit its output token limit before finishing. Ask for a smaller change or use another model. |
| flashcards | first_try | 0 | 89 | 8361 |  |
| workout-log | first_try | 0 | 64 | 6047 |  |
| event-page | healed | 2 | 54 | 13705 |  |
| job-board | first_try | 0 | 67 | 6482 |  |
| travel-planner | first_try | 0 | 53 | 8293 |  |
| movie-watchlist | first_try | 0 | 50 | 6690 |  |
| inventory | first_try | 0 | 61 | 6869 |  |
| habitat-guide | provider_error | 0 | 3 | 752 | Error: Groq's usage limit was reached. Try again in 8 minutes. |
| pomodoro | provider_error | 0 | 3 | 771 | Error: Groq's usage limit was reached. Try again in 8 minutes. |

A run works when every page opens, shows content and throws no uncaught error. This does not check that each feature behaves correctly. Pages with parameters, such as /post/:id, are not opened.
