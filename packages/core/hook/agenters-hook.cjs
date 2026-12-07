#!/usr/bin/env node
/*
 * Agenters hook. Claude Code runs this for each hook event with the event JSON on stdin.
 * It forwards the payload to the local Agenters daemon and ALWAYS exits 0.
 *
 * Rules: no dependencies, fail open, never print anything unless the daemon returned an explicit
 * Approve/Deny decision for a PermissionRequest. If the daemon is down, slow or broken, Claude Code
 * carries on as if this hook didn't exist.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");

// Cursor runs Claude Code's hooks too. Its CLI (Grok Build) sets GROK_SESSION_ID on every hook; the Cursor
// app sends its own event names (camelCase, e.g. beforeSubmitPrompt) and a cursor_version. Those events
// belong to Cursor, not to Claude Code (whose event names are PascalCase).
let agent = process.env.GROK_SESSION_ID ? "cursor" : process.argv[2] || "claude-code";
const home = process.env.AGENTERS_HOME || path.join(os.homedir(), ".agenters");
let finished = false;

function done(output) {
  if (finished) return;
  finished = true;
  try {
    if (output) process.stdout.write(output);
  } catch (_) {}
  process.exitCode = 0;
  // Let stdout flush, then leave even if a socket is still open.
  setImmediate(() => process.exit(0));
}

process.on("uncaughtException", () => done());
process.on("unhandledRejection", () => done());

// Safety net until we know which event this is.
let hardStop = setTimeout(() => done(), 5000);
hardStop.unref();

function readConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
    if (typeof cfg.port === "number" && typeof cfg.token === "string") return cfg;
  } catch (_) {}
  return null;
}

const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("error", () => done());
process.stdin.on("end", () => {
  try {
    const text = Buffer.concat(chunks).toString("utf8");
    if (!text.trim()) return done();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch (_) {
      return done();
    }
    const cfg = readConfig();
    if (!cfg) return done();
    if (payload && (payload.cursor_version || /^[a-z]/.test(String(payload.hook_event_name || "")))) agent = "cursor";

    const isPermission = payload && payload.hook_event_name === "PermissionRequest";
    // Set by Agenters when it starts Claude Code for a chat: the user answers in the app, so wait longer.
    const driven = process.env.AGENTERS_DRIVEN === "1";
    const approvals = cfg.approvals || {};
    const waitSec = !isPermission ? 0 : driven ? 590 : approvals.enabled ? Math.min(Math.max(Number(approvals.timeoutSec) || 25, 1), 100) : 0;
    const budgetMs = waitSec ? waitSec * 1000 + 3000 : 2500;
    clearTimeout(hardStop);
    hardStop = setTimeout(() => done(), budgetMs);
    hardStop.unref();

    const body = JSON.stringify({ agent, receivedAt: new Date().toISOString(), payload, driven });
    const req = http.request(
      {
        host: "127.0.0.1",
        port: cfg.port,
        method: "POST",
        path: "/events",
        timeout: budgetMs,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          authorization: "Bearer " + cfg.token,
        },
      },
      (res) => {
        const out = [];
        res.on("data", (c) => out.push(c));
        res.on("error", () => done());
        res.on("end", () => {
          if (!isPermission || res.statusCode !== 200) return done();
          try {
            const reply = JSON.parse(Buffer.concat(out).toString("utf8"));
            const ho = reply && reply.hookOutput;
            const behavior = ho && ho.hookSpecificOutput && ho.hookSpecificOutput.decision && ho.hookSpecificOutput.decision.behavior;
            if (behavior === "allow" || behavior === "deny") return done(JSON.stringify(ho));
          } catch (_) {}
          done();
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      done();
    });
    req.on("error", () => done());
    req.end(body);
  } catch (_) {
    done();
  }
});
