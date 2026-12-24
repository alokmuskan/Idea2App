# Idea2App

Describe a product in four answers and get a working React app: planned, built, previewed in your
browser, fixed when it breaks, and shipped to GitHub and Vercel.

![The builder with an app it generated](docs/images/builder.png)

## Features

- **Plan first:** review, change or regenerate the plan before anything is built.
- **Live build:** files stream in and the app runs in the browser with WebContainers.
- **Click to edit:** pick an element in the preview and describe the change; only its file is touched.
- **Self-healing:** compile errors, crashes and blank pages are sent to the AI, fixed and rechecked, up to three times per message.
- **Version history:** every change is saved as a version. See what changed line by line, and go back to any version without losing the later ones.
- **Long answers:** when an answer hits the output limit, the finished files are kept and the AI is asked for the missing ones.
- **Layout check:** after each change, pages are measured at phone and desktop width; overlaps, sideways scrolling and cut-off text get one automatic fix, which is undone if it does not help.
- **Design check:** on request, an AI looks at a page on a phone and a desktop and suggests improvements. You choose which ones to make.
- **Real database and login (not yet tried on Supabase itself):** an option next to the plan. The app saves its data in your own Supabase project; Idea2App writes the tables and access rules, not the AI.
- **Name and logo:** suggested with the plan, editable, and added to the app.
- **Usage limit:** a daily AI token limit per signed-in person, with an optional limit for everyone together.
- **Choice of AI:** Groq, OpenAI, Claude or Gemini.
- **Saved projects:** stored in Supabase and reopened from the landing page (optional).
- **Push & Deploy:** to GitHub and Vercel (optional).

What is finished, what is next and what has been learned is in [docs/STATUS.md](docs/STATUS.md). The steps that need
your own accounts are in [YOUR_STEPS.md](YOUR_STEPS.md).

![The start page](docs/images/start.png)

Generated apps use React, Vite, Tailwind CSS and React Router. They keep sample data in localStorage, unless
you choose a real database.

## Run it

You need Node.js 22.7 or newer and one AI key. [Groq](https://console.groq.com/keys) is the default.

```
npm install
copy .env.example .env.local
npm run dev
```

On macOS or Linux, use `cp` instead of `copy`. Add your key to `.env.local`, then open
http://localhost:3000. WebContainers work best in Chrome or Edge.

## Optional setup

Every setting is explained in [.env.example](.env.example). Restart the server after changing one.

**Saved projects.** Create a Supabase project, run [supabase/schema.sql](supabase/schema.sql) in its
SQL Editor, then set `SUPABASE_URL` and `SUPABASE_KEY`. Run the file again after updates that change it.

**GitHub login.** Create an OAuth app under GitHub > Settings > Developer settings, with the callback
URL `http://localhost:3000/api/auth/callback`. Then set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
and `SESSION_SECRET`. Projects saved before login was turned on are not shown afterwards.

**Push & Deploy.** Set `VERCEL_TOKEN`. GitHub pushes use the signed-in user's account, or
`GITHUB_TOKEN` when login is off.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm test` | Tests; no keys or internet needed |
| `npm run test:browser` | Uses the built app in Chrome with a simulated AI (about 5 minutes). Needs `npm run build` first, Chrome and internet, but no keys. Add names to run only some, such as `-- database tabs` |
| `npm run lint` | ESLint |
| `npm run build` | Production build |
| `npm run bench` | Reliability benchmark; uses real AI quota, see [bench/README.md](bench/README.md) |
| `npm start` | Serve the production build; needs login or `ALLOW_NO_LOGIN=1` |

## How it works

```mermaid
flowchart LR
  subgraph browser [Your browser]
    brief[Brief and chat] --> approve[Plan you approve]
    engine[Files] --> container[WebContainer<br/>npm install, Vite]
    container --> preview[Live preview]
    preview -- errors, layout mistakes --> healer[Self-healing]
    engine --> versions[(Version history)]
  end
  subgraph server [Next.js server]
    chat[Planner and code generator]
    design[Design check]
  end
  approve --> chat
  healer --> chat
  chat -- streamed files --> engine
  preview -- screenshots --> design
  chat --> ai[Groq, OpenAI, Claude or Gemini]
  design --> ai
  preview -. app data .-> db[(Your Supabase project)]
  engine --> ship[GitHub and Vercel]
```

The server checks the login and the usage limit before each AI request.

| Path | Purpose |
|---|---|
| `app/api/chat` | Planning, intent detection and code generation |
| `app/api/auth`, `lib/auth.js` | GitHub login and access rules |
| `lib/usageLimit.js`, `app/api/usage` | Daily AI token limit |
| `app/api/projects`, `lib/supabase.js` | Saved projects |
| `lib/providers.js` | One interface for all AI providers |
| `lib/chatOrchestrator.js`, `lib/parser.js` | Turn the AI's reply into files and commands |
| `lib/engine.js`, `lib/webcontainer.js` | Run the generated app |
| `lib/previewBridge.js`, `lib/elementEdit.js` | Pick an element in the preview and edit only its file |
| `lib/appHealer.js` | Detect and fix errors in the running app |
| `lib/activeTab.js` | Let one tab at a time use the builder |
| `lib/versionHistory.js`, `lib/versionStore.js` | Save versions in the browser |
| `lib/compareFiles.js` | Compare two versions line by line |
| `lib/continueAnswer.js` | Finish answers that were cut off |
| `lib/layoutCheck.js`, `lib/layoutHealer.js` | Measure the layout and fix mistakes |
| `lib/designReview.js`, `app/api/design` | Let an AI look at screenshots of a page |
| `lib/dataModel.js`, `lib/backendSql.js`, `lib/backendClient.js` | Database, access rules and login for generated apps |
| `lib/projectRepairs.js` | Fix common mistakes without AI, such as missing packages |
| `lib/shipping.js` | GitHub and Vercel |

## Security

- `npm run dev` and `npm start` accept connections from your own computer only.
- API keys stay on the server. The login session is an encrypted cookie that page scripts cannot read.
- **Hosting** needs GitHub login, `APP_ORIGIN`, and a start command that listens on the host's address.
  Without `ALLOWED_GITHUB_USERS`, anyone with a GitHub account can use your AI quota, up to
  `AI_DAILY_TOKENS_PER_USER` a day each. Set `AI_DAILY_TOKENS_TOTAL` to limit everyone together.
