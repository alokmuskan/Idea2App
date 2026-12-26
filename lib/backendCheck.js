// Looks at a Supabase project as a signed-out visitor, straight from the builder's browser: are the
// tables there, and are they closed to people who should not see or change them?

const TIMEOUT_MS = 15000;
// Matches no row, so nothing is deleted even if the rules are missing.
const NO_ROW = "00000000-0000-0000-0000-000000000000";
const RUN_SQL = "Run the setup SQL in Supabase, then check again.";

async function request({ url, key }, path, method = "GET") {
  let response;
  try {
    response = await fetch(`${url}${path}`, { method, headers: { apikey: key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new Error("Could not reach the Supabase project. Check the URL, and whether the project is paused in Supabase.");
  }
  const data = await response.json().catch(() => null);
  return { status: response.status, ok: response.ok, code: data?.code, data };
}

// Returns what is wrong with a table, or "".
async function checkTable(connection, { name, access, fields }) {
  const columns = ["id", "user_id", "created_at", ...fields.map((field) => field.name)].join(",");
  const [read, remove] = await Promise.all([
    request(connection, `/rest/v1/${name}?select=${columns}&limit=1`),
    request(connection, `/rest/v1/${name}?id=eq.${NO_ROW}`, "DELETE"),
  ]);
  if (["PGRST205", "42P01"].includes(read.code)) return `The table "${name}" does not exist yet. ${RUN_SQL}`;
  if (["PGRST204", "42703"].includes(read.code)) return `The table "${name}" lacks some fields. ${RUN_SQL}`;

  const refused = (result) => result.code === "42501";
  for (const result of [read, remove]) {
    if (!result.ok && !refused(result)) {
      return `The table "${name}" could not be checked: ${result.data?.message || `error ${result.status}`}`;
    }
  }
  if (access === "private" && !refused(read)) return `Visitors may read the private table "${name}". ${RUN_SQL}`;
  if (!refused(remove)) return `Visitors may delete from the table "${name}". ${RUN_SQL}`;
  if (access === "public_read" && refused(read)) return `Visitors cannot read the public table "${name}". ${RUN_SQL}`;
  return "";
}

// connection: from readConnection(). model: from readDataModel(), or null to check only the connection.
// Returns { problems, notes }, both lists of texts for the user. Without problems, all is well.
export async function checkBackend(connection, model) {
  const settings = await request(connection, "/auth/v1/settings");
  if (settings.status === 401 || settings.status === 403) {
    throw new Error("Supabase does not accept this key. Copy the publishable key of this project again.");
  }
  if (!settings.ok) throw new Error(`Supabase answered with error ${settings.status}. Try again in a moment.`);

  const problems = [];
  const notes = [];
  if (settings.data?.external?.email === false) {
    problems.push("Logging in with email is turned off. Turn on the Email provider under Authentication in Supabase.");
  } else if (settings.data?.disable_signup) {
    problems.push("New users cannot sign up. Allow new users to sign up under Authentication in Supabase.");
  } else if (settings.data?.mailer_autoconfirm === false) {
    notes.push(
      "New users must confirm their email address first. Supabase's built-in email is only meant for testing: " +
        "turn off \"Confirm email\" under Authentication, or set up your own email service there."
    );
  }
  const results = await Promise.all((model?.tables ?? []).map((table) => checkTable(connection, table)));
  problems.push(...results.filter(Boolean));
  return { problems, notes };
}
