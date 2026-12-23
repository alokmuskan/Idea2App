# Benchmark

Measures how often the builder produces a working app. It drives the real builder page in Chrome or
Edge, so generated code runs only inside the WebContainer. **It uses your real AI quota.**

```
npm run bench -- --limit 3          # the first three runs
npm run bench -- --suite bugs       # only the planted bugs
npm run bench                       # everything that has not run yet
```

| Suite | What it measures |
|---|---|
| `ideas` | 30 fixed app ideas: does the generated app work, with and without self-healing? |
| `bugs` | 13 bugs planted in `fixture/`: how often does self-healing repair them? |

Results go to `results/<name>/`. Running the command again continues where it stopped, so a run can be
spread over several days. Use `--name` to start a separate run, for example to compare two models.
Other options: `--only id,id`, `--provider groq`, `--headed`, `--skip-build`.

`node bench/layout.mjs --name <name>` measures the layout of the apps a run saved, at phone and desktop
width. It uses no AI quota.

The report shows a 95% range next to each rate, because 30 runs give only a rough estimate. Runs the AI
provider refused for a passing reason, such as a rate limit, are not counted and are tried again next
time. Requests too large for your plan (error 413) do count as failures.
