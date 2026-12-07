// Keep tests away from the user's real ~/.agenters and Keychain.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.AGENTERS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "agenters-test-"));
process.env.AGENTERS_SECRETS = "file";
// Chats in tests run in this repo: don't write checkpoints into its .git (checkpoints.test.ts uses its own repos).
process.env.AGENTERS_CHECKPOINTS = "off";
