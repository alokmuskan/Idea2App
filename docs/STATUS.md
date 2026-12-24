# Project status

Last updated 24 December 2026. Start here when picking the project up again. Setup and structure are in
the [README](../README.md).

## Pick up here

The work in progress is **real backends** (generated apps with a database and login), on `feature/backends`.
Steps 1 to 6 of 7 are done and committed; see "Real backends" below.

1. **Try it on Supabase (step 7).** This needs a free Supabase project. Run `npm run dev`, enter an idea for a booking
   app, tick "Use a real database", connect Supabase, run the setup SQL and build. Sign up with two accounts: each must
   see only their own bookings. Then ask for a change that needs new data, such as "add notes to each booking".
2. **Finish the "before" benchmark.** 18 of 30 ideas are done, and 17 of them work. It must run with the
   code from before the layout check, so the two runs can be compared:

   ```
   git switch feature/click-to-edit
   npm install
   npm run bench -- --name baseline
   git switch feature/backends
   npm install
   ```

   Results are in `bench/results/baseline/report.md`. It stops when Groq's quota runs out and continues
   when started again.
3. **Decide on the AI screenshot check** (see "Left to do").
4. **Run the "after" benchmark** on `feature/backends` with `--name visual-check`, and compare.
5. **Merge.** `feature/backends` contains everything. It has not been pushed.

## Branches

| Branch | Contains | On GitHub (as last fetched) |
|---|---|---|
| `main` | The original version | Yes |
| `fix/core-pipeline` | Everything up to the Next.js 16 upgrade | Yes |
| `feature/benchmark` | The above, plus the benchmark and repair fixes | No |
| `feature/click-to-edit` | The above, plus click to edit and blank page detection | No |
| `feature/visual-check` | The above, plus the layout check and continued answers | No |
| `feature/version-history` | The above, plus version history and one tab at a time | No |
| `feature/usage-limit` | The above, plus the AI usage limit | No |
| `feature/backends` | **All work so far** | No |
| `upgrade/next-16` | Same as `fix/core-pipeline`; can be deleted | No |

## Done

| Feature | Checked with |
|---|---|
| Brief, plan approval, streaming build, live preview | Real Groq |
| App name and logo | Real Groq |
| Self-healing of compile and runtime errors | Real Groq |
| Self-healing of blank pages | Simulated AI only |
| Small repairs: missing packages and script tags, no AI needed | Saved real apps |
| Fitting requests into small provider limits | Real Groq |
| Click to edit | Real Groq, React 18 and 19 |
| Daily AI token limit per person and for everyone | Simulated AI and login in Chrome; counts match real Groq; SQL on a real Postgres, not yet on Supabase |
| One builder tab at a time; signing out closes the builder in every tab | Simulated AI and login, in Chrome |
| Version history: compare and restore earlier versions | Simulated AI, in Chrome |
| Continues answers that hit the output limit | Real Groq, with a lowered limit |
| Layout check at phone and desktop width, with one automatic fix | Real Groq |
| Reliability benchmark (30 ideas, 13 planted bugs) | Real Groq |
| Real database and login for generated apps, also for later changes (steps 1 to 6) | Simulated AI in Chrome with two accounts; our SQL on a real Postgres; real Groq builds, see below; not yet on Supabase |
| OpenAI, Claude and Gemini | Simulated only |
| Saved projects (Supabase) | A local stand-in only |
| GitHub login | Simulated only |
| Push & Deploy (GitHub, Vercel) | Simulated only |
| Next.js 16 and React 19 | Tests, build and browser |

`npm test` runs 126 tests without keys or internet.

`npm run build` and then `npm run test:browser` uses the builder in Chrome, with a simulated AI (`tests/browser/`):

| Test | Checks |
|---|---|
| `database` | An app with a real database, from the plan to two people using it |
| `panel` | The Database panel |
| `versions` | Version history, continued answers and an automatic repair |
| `tabs` | One builder tab at a time, and signing out |
| `usageLimit` | The daily AI limit |
| `layout`, `layoutRules` | The layout check |

`fakeSupabase.mjs` stands in for Supabase and runs our SQL on a real Postgres; it cannot replace the test on Supabase itself.
`node tests/browser/realDatabaseApp.mjs` does one build and one change with real Groq (about 20,000 tokens) and is not part of the run.

## Left to do

**AI screenshot check, on a button (optional)**
- The measured layout check is done. It found no problems in the 16 benchmark apps measured so far, so
  the small-screen rule in the build prompt seems to work, and the check is mainly a safety net.
- An AI check could judge what cannot be measured, such as poor contrast, weak spacing or a dull design.
  `lib/providers.js` only sends text today. Groq's documented option is `qwen/qwen3.8-27b`, a preview
  model. The builder cannot screenshot the preview from outside, so the page has to draw itself; some
  images or fonts may be missing.

**Cut-off answers: one check left**
- The `quiz-maker` idea failed in the baseline because the answer was cut off at Groq's 8,000 tokens per
  minute. The builder now keeps the finished files and asks for the missing ones (up to 3 times).
- Checked with real Groq and `GROQ_MAX_OUTPUT_TOKENS=4000`. Still to see: an answer cut off at the normal
  limit, where the builder first has to wait up to a minute for the quota. The "after" benchmark covers it.
- Automatic repairs and click-to-edit changes are not continued, because they are small.

**Real backends** (plan and design: [BACKEND_PLAN.md](BACKEND_PLAN.md))

How it works now: "Use a real database" next to the plan makes the planner describe what the app stores. Our
code checks that and writes the SQL, the access rules and `src/lib/db.js`; the AI only calls that file. The
Database panel connects the user's own Supabase project, shows the SQL to paste, and checks the result.

| Step | State |
|---|---|
| 1. Data description to SQL and access rules | Done |
| 2. Login and data file for the app | Done |
| 3. Database panel: connect, copy SQL, check | Done |
| 4. Planning and building apps that use it | Done |
| 5. Later changes to the data | Done. The planner proposes only additions, our code merges them, and the chat asks to run the SQL again. Nothing is changed or removed |
| 6. Deploy | Done: a note on the site address in Supabase, shown after deploying |
| 7. Real test on Supabase with two accounts | Needs a free Supabase project |

Checked with real Groq on a reading list app (`realDatabaseApp.mjs`): the build, signing up, and then "let me set a date
by which I want to finish each book", which added one field, changed only the files involved and kept the app running.
It took several tries on 24 December; what went wrong and was fixed is in "What real runs taught us".

Also open:
- Changing who can see an existing table, or renaming or removing data, is not possible from the chat.
- Click to edit works on one file and cannot add new data. The normal chat can.
- People cannot share private rows with each other: a lender cannot see who asked to borrow something. A third
  access level would allow it (see the risks in the plan).
- An app that was built without a database cannot switch to one.

**Try with real accounts** (steps in the README): Supabase, GitHub login, Vercel, and any AI provider
besides Groq that you plan to use.

**Before sharing it online**
- Set `AI_DAILY_TOKENS_TOTAL`, because one person can have several GitHub accounts. If Supabase is used, run
  `supabase/schema.sql` again: the usage limit needs its new table and functions, and saving projects needs the
  new `backend` column.
- GitHub login, `ALLOWED_GITHUB_USERS`, `APP_ORIGIN`, and a start command that listens on the host's address.
- A demo video of about 60 seconds, and screenshots and an architecture diagram in the README.

## Known limits

- The Groq account used here allows 8,000 tokens a minute and 100 requests a day per model. Groq counts the
  prompt plus the room reserved for the answer. `lib/providers.js` shrinks requests to fit.
- Normal chat edits send all the code. If that is too large for the AI provider's plan, they send only the files that the
  plan names and those connected to them. A change that involves many files can still be refused as too large.
- The benchmark checks that every page opens, shows content and throws no error. It does not check that
  features behave correctly.
- Versions are kept in the browser (IndexedDB), not in Supabase: up to 30 per project. They do not follow
  a project to another computer, and signing out deletes them.
- The AI usage limit covers AI tokens only, not deploys with the server's Vercel token.
- Generated apps have no server code of their own. With a real database, they talk to Supabase from the browser.

## What real runs taught us

These problems never showed up with simulated AI, so try changes with a real model too.

| Problem | Fix |
|---|---|
| Code imports packages that `package.json` lacks | Well-known ones are added automatically (`lib/projectRepairs.js`) |
| Groq refused every repair as too large (error 413) | Send fewer files and reserve less room for the answer |
| `index.html` did not load the app, so the page stayed blank | The script tag is added automatically |
| "Add a page" was taken for a new app, so the AI rewrote files without seeing them and features got lost | An app that exists is always changed, never created again |
| The AI answered a change with a patch, which was saved as the file | Clearer instructions; a patch is asked for again and never saved |
| The AI listed rows with `where: { id: undefined }`, which returns nothing | It can filter by a list of ids, and is told how to list everything |
| The AI treats database ids as numbers | The instructions say that ids are texts |
| Files wrapped in `<![CDATA[...]]>` | Unwrapped in `lib/parser.js` |
| Large packages take over 20 seconds on first load | The benchmark waits up to a minute |

The first trial, before these fixes, is kept in `bench/results/trial/`: 1 of 3 apps worked.

## Unexplained files

`smoke-test-result.json`, `streaming-test-result.json`, `streaming-response.txt` and
`streaming-response-reconstructed.txt` in the project root are left over from early tests. They can
probably be deleted.
