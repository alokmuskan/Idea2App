// The database settings that belong to a project: { appId, connection, model }.
// appId marks the app's tables and stays the same when a project gets a new id.
import { buildDatabaseFile, readConnection } from "./backendClient.js";
import { isAppId } from "./backendSql.js";
import { readDataModel } from "./dataModel.js";

const STORAGE_KEY = "builder:backend";

function valueOrNull(read, value) {
  try {
    return value ? read(value) : null;
  } catch {
    return null;
  }
}

export const dataModelOrNull = (value) => valueOrNull(readDataModel, value);

// For data from storage or a request. Leaves out anything invalid, so a secret key is never saved.
export function sanitizeBackend(value) {
  if (!value || !isAppId(value.appId)) return null;
  const connection = valueOrNull(readConnection, value.connection);
  const model = dataModelOrNull(value.model);
  return connection || model ? { appId: value.appId, connection, model } : null;
}

export function saveBackend(backend) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(backend));
}

// The settings of the project open in this browser, or null.
export function loadBackend() {
  try {
    return sanitizeBackend(JSON.parse(localStorage.getItem(STORAGE_KEY)));
  } catch {
    return null;
  }
}

// The file through which the app reaches its database, or null while something is missing.
export function databaseFileFor(backend) {
  return backend?.connection && backend.model ? buildDatabaseFile(backend.model, backend.connection) : null;
}
