# Your steps

What only you can do, because it needs your accounts or your decision. Tick things off as you go. Steps 1 and 2
matter most; the rest can wait. If something fails, note the step and the exact message.

**Keep secret:** never put keys in chat, screenshots or Git. They belong only in `.env.local`, which Git ignores.
Restart `npm run dev` after changing that file.

## 1. Back up your work on GitHub (5 minutes)

Most of the work exists only on this computer.

- [ ] Push the branch that contains everything:

  ```
  git push -u origin feature/backends
  ```

- [ ] Open https://github.com/alokmuskan/Idea2App, choose **Compare & pull request** and create it into `main`.
- [ ] Merge it when you are happy with step 2. Keep the branch `feature/click-to-edit` until step 6 is done.

## 2. Test the real database (30 minutes)

The database feature has only been tested against a stand-in so far.

- [ ] Create a free account at https://supabase.com and a **new, empty** project. Wait until it is ready.
- [ ] In Supabase, copy the **Project URL** and the **publishable** key (`sb_publishable_...`) from Project Settings.
      Never use the secret key here.
- [ ] Optional, for easier testing: in Supabase under Authentication, turn off **Confirm email**. Otherwise every
      new account has to open a link in an email first.
- [ ] Run `npm run dev` and open http://localhost:3000 in Chrome.
- [ ] Enter an idea, for example: *people forget their appointments / hairdressers / book an appointment / Calendly*.
- [ ] Tick **Use a real database** next to the plan and wait for the new plan.
- [ ] Paste the URL and key into the **Database** panel and press **Connect**.
- [ ] Press **Copy SQL**, then **Open SQL Editor**. Paste, press **Run**, come back and press **Check**.
      It should say "Everything is set up".
- [ ] Press **Confirm and build**. In the preview, sign up as a first person and add a booking.
- [ ] Log out, sign up with a second email address and look at the bookings.
      **The second person must not see the first one's booking.** This is the most important check.
- [ ] Log in as the first person again: the booking is still there.
- [ ] In the chat, ask: *add notes to each booking*. The reply says that new data is stored. Copy the SQL and run it
      again, press **Check**, and see that the old booking is still there.

## 3. Try saved projects (15 minutes, optional)

This keeps Idea2App's own projects online. Use a **different** Supabase project from the one in step 2.

- [ ] Run the whole file `supabase/schema.sql` in that project's SQL Editor.
- [ ] Put its URL in `SUPABASE_URL` and its **secret** key (`sb_secret_...`) in `SUPABASE_KEY`, both in `.env.local`.
- [ ] Restart, build or change something, and see "Saved" at the top. Your project should be listed on the start page.

## 4. Try GitHub login (15 minutes, needed for hosting)

- [ ] On GitHub: Settings > Developer settings > OAuth Apps > New. Callback URL:
      `http://localhost:3000/api/auth/callback`
- [ ] Put `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in `.env.local`.
- [ ] Create a `SESSION_SECRET` with this command and add it too:

  ```
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```

- [ ] Restart, sign in, build something and sign out. The project must disappear from the browser after signing out.

## 5. Try Push & Deploy (10 minutes)

- [ ] Create a token at https://vercel.com/account/tokens and set `VERCEL_TOKEN` in `.env.local`.
- [ ] Press **Push & Deploy** in the builder. This creates a real GitHub repository and a real website.
      GitHub needs step 4, or a `GITHUB_TOKEN`.
- [ ] Open **Live URL**. For an app with a database, follow the note about the **Site URL** that appears below the button.

## 6. Finish the benchmark (a few days, mostly waiting)

It gives you honest numbers for your resume. It uses most of a day's free Groq quota, so do it on a day when you do
not need the builder. When it stops because the quota is used up, run the same command again the next day.

- [ ] Before: the version without the layout check. 18 of 30 ideas are done.

  ```
  git switch feature/click-to-edit
  git checkout feature/backends -- bench/results/baseline
  npm install
  npm run bench -- --name baseline
  ```

  The second line brings the 18 finished results along; without it the benchmark starts from zero. This file is not
  on that branch, so keep a copy open. On later days, run only the last line. When all ideas are done, save the results:

  ```
  git add bench/results/baseline
  git commit -m "Finish the baseline benchmark"
  ```

- [ ] After: the current version (about 300,000 tokens, so two or three days).

  ```
  git switch feature/backends
  git checkout feature/click-to-edit -- bench/results/baseline
  git commit -m "Add the finished baseline benchmark"
  npm install
  npm run bench -- --name visual-check
  ```

- [ ] Compare `bench/results/baseline/report.md` with `bench/results/visual-check/report.md`. Until then, the number
      you can use is: **17 of 18 generated apps worked, 15 of them without any repair.**

## 7. Record a demo (30 minutes)

- [ ] Record about 60 seconds: idea, plan, build, click an element and change it, sign up in an app with a database.
      Cut out the waiting. Make sure that no keys or email addresses are visible.
- [ ] Add the link at the top of the README and to your resume.

## 8. Put it online (optional)

- [ ] Do steps 3 and 4 first. Hosting needs the login, and the usage limit needs the database to count reliably.
- [ ] Set all the variables on the host, with these as well: `APP_ORIGIN` (the public address), `AI_DAILY_TOKENS_TOTAL`
      (protects your AI quota) and, to start with, `ALLOWED_GITHUB_USERS` (only people you know).
- [ ] Change the callback URL of the GitHub OAuth app to `https://your-address/api/auth/callback`.
- [ ] Check StackBlitz's terms for WebContainers if you ever want to earn money with it.

## 9. Small decisions

- [ ] Delete these leftovers from early tests in the project root, if you do not need them: `smoke-test-result.json`,
      `streaming-test-result.json`, `streaming-response.txt`, `streaming-response-reconstructed.txt`.
- [ ] Try another AI provider by adding its key to `.env.local`. OpenAI, Claude and Gemini have only been tested with
      simulated answers.
