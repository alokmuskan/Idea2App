// The database settings that belong to a project: { appId, connection, model }.
// appId marks the app's tables and stays the same when a project gets a new id.
import { readConnection } from "./backendClient.js";
import { isAppId } from "./backendSql.js";
import { readDataModel } from "./dataModel.js";

function valueOrNull(read, value) {
  try {
    return value ? read(value) : null;
  } catch {
    return null;
  }
}

// For data from storage or a request. Leaves out anything invalid, so a secret key is never saved.
export function sanitizeBackend(value) {
  if (!value || !isAppId(value.appId)) return null;
  const connection = valueOrNull(readConnection, value.connection);
  const model = valueOrNull(readDataModel, value.model);
  return connection || model ? { appId: value.appId, connection, model } : null;
}
