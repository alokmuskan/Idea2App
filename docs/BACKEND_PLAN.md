# Plan: real backends for generated apps

Status: approved. Steps 1 to 6 are done.

## Goal

A generated app can keep its data in a real database and let its users sign up and log in, using the
builder user's own Supabase project.

## Main idea: the AI describes the data, our code writes the security

The AI outputs a small data model. Our own tested code turns it into SQL, access rules and a client file.
The AI never writes SQL or access rules, because one wrong rule would expose everyone's data.

```
<data>
{ "tables": [{ "name": "bookings", "access": "private",
               "fields": [{ "name": "starts_at", "type": "datetime", "required": true }] }] }
</data>
```

| `access` | Who reads | Who changes |
|---|---|---|
| `private` | The owner of the row | The owner of the row |
| `public_read` | Everyone | The owner of the row |

Every table gets `id`, `user_id` and `created_at`. Anything not on a fixed list of types and names is refused.

## Assumptions

- Each builder user connects **their own** Supabase project. Hosting everyone's data in ours would make us
  responsible for it, and one mistake would affect every app.
- Only the project URL and the **publishable** key go into the app. Supabase documents that key as safe in
  a browser when row level security is on. A secret key is refused, and never asked for.
- Version 1: the user pastes the SQL into Supabase's SQL Editor. Running it for them needs an OAuth app with
  access to their account, so it comes later.

## Steps

Each step works and is tested on its own.

1. **Data model to SQL (done).** `lib/dataModel.js` checks the model, `lib/backendSql.js` writes tables, grants and
   rules. Tests run on a real Postgres (PGlite, a new dev dependency) and try to read and change another
   user's rows.
2. **Client file (done).** `lib/backendClient.js`. Our code writes `src/lib/db.js` into the app: sign up, log in, log out, and list, add,
   change and delete per table. AI edits to this file are ignored.
3. **Connect panel (done).** `components/BackendPanel.jsx`, `lib/backendCheck.js`. Paste the URL and publishable key, copy the SQL, press "Check". The check confirms that
   the tables exist and that a signed-out visitor cannot read private ones.
4. **Generation (done).** `lib/backendPrompt.js`. "Use a real database" next to the plan. The planner and system prompt then allow login and
   data through `src/lib/db.js` only. Without it, apps are built as they are today.
5. **Later changes (done).** When a chat request needs new data, the planner describes only the additions.
   `extendDataModel` merges them: new tables, and new fields that are always optional because older rows have no value.
   Existing tables, fields and access levels never change. The same setup SQL is run again and adds what is missing.
6. **Deploy (done).** The app already contains the URL and publishable key. After deploying, a note explains how to set
   the site address in Supabase, which login emails need.
7. **Real test.** A booking app with two accounts: each sees only their own bookings.

## Files

New: `lib/dataModel.js`, `lib/backendSql.js`, `lib/backendClient.js`, `components/BackendPanel.jsx`, tests.
Changed: `lib/systemPrompt.js`, `lib/planningStep.js`, `lib/parser.js`, `lib/chatOrchestrator.js`,
`lib/projectRepairs.js` (add `@supabase/supabase-js`), `lib/currentProject.js`, `app/api/chat/route.js`,
`app/builder/page.jsx`.

## Risks

- **Data leaks.** The biggest one. Handled by steps 1 and 3, not by trusting the AI.
- **Small AI limits.** The extra instructions make requests larger, and Groq allows 8,000 tokens a minute here.
  They are sent only when the option is on.
- **Login emails.** Supabase can require users to confirm their address, and its built-in email is meant for
  testing. The panel has to explain this.
- **Restoring a version** changes the code but not the database. The version list says so.
- **Self-healing** must not "fix" a missing table by changing code. That error should point to the SQL instead.
- **Rows shared between two people** are not possible yet: a lender cannot see who asked to borrow something. The
  planner is told to leave such features out. A third access level, "also visible to the owner of the referenced
  row", would allow them.

## Not included

File uploads, payments, data shared by teams, admin roles, server functions, realtime updates.

## Decisions made

1. Users connect their own Supabase project.
2. In version 1 they paste the SQL into Supabase by hand.
