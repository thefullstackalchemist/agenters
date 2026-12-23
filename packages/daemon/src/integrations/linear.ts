/** The Linear integration: its key lives in Keys; the client is @agenters/linear. */
import { LinearClient, LinearError } from "@agenters/linear";
import { LINEAR_KEY_ID } from "@agenters/shared";
import { HttpError } from "../http.js";
import type { KeyVault } from "../keys.js";

export function linearClient(keys: KeyVault): LinearClient {
  const key = keys.value(LINEAR_KEY_ID);
  if (!key) throw new HttpError(400, "Add your Linear API key first.");
  return new LinearClient(key);
}

/** Linear's errors are the user's to fix (a refused key, a missing ticket): 401 / 502 with its message. */
export async function linearErrors<T>(p: () => Promise<T>): Promise<T> {
  try {
    return await p();
  } catch (e) {
    if (e instanceof LinearError) throw new HttpError(e.auth ? 401 : 502, e.message);
    throw e;
  }
}
