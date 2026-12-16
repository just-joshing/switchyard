import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { changelog, copilotStatus, installed, markReviewed, mentions, sdkSurface } = await import("../src/broker/copilot-review.ts");

/** A fake ~/.copilot/pkg folder with a CLI version whose SDK has these RPCs, events and session options. */
function cli(pkg: string, version: string, sdk: { rpc: string[]; events: string[]; options: string[] }, notes: Record<string, unknown> = {}) {
  const dir = join(pkg, version, "copilot-sdk");
  mkdirSync(join(dir, "generated"), { recursive: true });
  // Every other one goes through the SDK's cancellable helper, the way some real ones do.
  writeFileSync(join(dir, "index.js"), sdk.rpc.map((m, i) => i % 2 ? `  x: async (p, signal) => sendCancellableRequest(connection, "${m}", p, signal),` : `  x: async (p) => connection.sendRequest("${m}", p),`).join("\n"));
  writeFileSync(join(dir, "generated/session-events.d.ts"), sdk.events.map((e) => `export interface E {\n    type: "${e}";\n}`).join("\n"));
  writeFileSync(join(dir, "types.d.ts"), `export interface SessionInteractionOptions {\n${sdk.options.map((o) => `    ${o}?: string;`).join("\n")}\n}\nexport interface Unrelated {\n    ignored: string;\n}\n`);
  writeFileSync(join(pkg, version, "changelog.json"), JSON.stringify({ $schema: "x", unpublished: [], ...notes }));
}

const source = `session.rpc.canvas.open({}); client.rpc.account.getCurrentAuth(); on("session.idle"); ({ onUserInput: 1 })`;

test("a feature counts as used when the source calls the RPC, handles the event or sets the option", () => {
  assert.ok(mentions(source, "rpc", "session.canvas.open"));
  assert.ok(mentions(source, "rpc", "account.getCurrentAuth"));
  assert.ok(!mentions(source, "rpc", "session.canvas.close"));
  assert.ok(mentions(source, "events", "session.idle"));
  assert.ok(!mentions(source, "events", "session.idle_soon"));
  assert.ok(mentions(source, "options", "SessionInteractionOptions.onUserInput"));
  assert.ok(!mentions(source, "options", "SessionInteractionOptions.onUser"));
});

test("an unreviewed CLI lists the SDK API and release notes it adds, and a reviewed one lists nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "sy-copilot-"));
  const pkg = join(root, "pkg"), reviewFile = join(root, "state/copilot-review.json"), src = join(root, "src");
  try {
    mkdirSync(src);
    writeFileSync(join(src, "hub.ts"), source);
    cli(pkg, "1.0.1", { rpc: ["session.canvas.open"], events: ["session.idle"], options: ["onUserInput"] });
    cli(pkg, "1.0.3", { rpc: ["session.canvas.open", "session.canvas.close", "account.getCurrentAuth"], events: ["session.idle", "session.goal_met"], options: ["onUserInput", "onPlan"] }, {
      "1.0.3": [{ type: "added", description: "Canvases can close" }, { type: "fixed", description: "A crash" }],
      "1.0.3-0": [{ type: "added", description: "Prerelease note" }],
      "1.0.2": [{ type: "improved", description: "Faster resume" }, { type: "improved", description: "Faster resume" }, { type: "added", description: "Canvases can close" }],
      "1.0.1": [{ type: "added", description: "Already had this" }],
    });
    mkdirSync(join(pkg, "1.0.2")); // a version still unpacking, with no SDK yet
    const opts = { pkg, reviewFile, sources: [src], linked: "1.0.1" };

    const first = copilotStatus(opts);
    assert.deepEqual(first.cli, { newest: "1.0.3", linked: "1.0.1", runtime: undefined });
    assert.equal(first.reviewed, null);
    assert.equal(first.whatsNew?.from, "1.0.1");
    assert.deepEqual(first.whatsNew?.changelog.map((e) => `${e.version} ${e.description}`), ["1.0.3 Canvases can close", "1.0.2 Faster resume"]);
    assert.deepEqual(first.whatsNew?.added, {
      rpc: [{ name: "account.getCurrentAuth", used: true }, { name: "session.canvas.close", used: false }],
      events: [{ name: "session.goal_met", used: false }],
      options: [{ name: "SessionInteractionOptions.onPlan", used: false }],
    });

    markReviewed(reviewFile, pkg, "1.0.3", new Date("2026-12-16T09:00:00Z"));
    assert.deepEqual(copilotStatus(opts), { cli: first.cli, reviewed: { cli: "1.0.3", at: "2026-12-16T09:00:00.000Z" }, whatsNew: null });
    assert.equal(copilotStatus({ ...opts, since: "1.0.1" }).whatsNew?.added.rpc.length, 2);
    assert.throws(() => copilotStatus({ ...opts, since: "1.0.2" }), /isn't installed with its SDK/);

    // The next review compares against the reviewed version's API even after its folder is gone.
    cli(pkg, "1.0.4", { rpc: ["session.canvas.open", "session.canvas.close", "account.getCurrentAuth", "session.goals.set"], events: ["session.idle"], options: ["onUserInput", "onPlan"] });
    rmSync(join(pkg, "1.0.3"), { recursive: true });
    const next = copilotStatus(opts).whatsNew;
    assert.equal(next?.from, "1.0.3");
    assert.deepEqual(next?.added, { rpc: [{ name: "session.goals.set", used: false }], events: [], options: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prerelease CLIs like 1.0.128-2 count, sort before their release, and list only the notes added since the last one", () => {
  const root = mkdtempSync(join(tmpdir(), "sy-copilot-"));
  const pkg = join(root, "pkg"), reviewFile = join(root, "state/copilot-review.json");
  try {
    const sdk = { rpc: ["session.canvas.open"], events: ["session.idle"], options: ["onUserInput"] };
    for (const v of ["1.0.126-2", "1.0.126-3", "1.0.126-4", "1.0.127-2"]) cli(pkg, v, sdk);
    cli(pkg, "1.0.128-2", { ...sdk, rpc: [...sdk.rpc, "session.model.getSelectionCatalog"] }, {
      "1.0.128-2": [{ type: "added", description: "Agent plugins 1.1" }, { type: "fixed", description: "A crash" }],
      "1.0.128-1": [{ type: "improved", description: "Faster model picker" }],
      "1.0.128-0": [{ type: "added", description: "Prefer your saved model" }],
      "1.0.127": [{ type: "improved", description: "Time zone rules" }],
      "1.0.127-2": [{ type: "fixed", description: "Context estimate" }],
      "1.0.127-0": [{ type: "improved", description: "Time zone rules" }],
      "1.0.126": [{ type: "added", description: "Reasoning summaries" }],
      "1.0.126-4": [{ type: "added", description: "Reasoning summaries" }],
    });
    mkdirSync(join(pkg, "0.0.420")); // an old CLI without an SDK
    mkdirSync(join(pkg, ".extracting-1.0.129-0-4242-1765886400000-1/copilot-sdk"), { recursive: true }); // one the CLI is still unpacking
    mkdirSync(join(pkg, ".session-operation-locks"));
    const opts = { pkg, reviewFile, sources: [] };

    assert.deepEqual(installed(pkg), ["1.0.126-2", "1.0.126-3", "1.0.126-4", "1.0.127-2", "1.0.128-2"]);
    const first = copilotStatus(opts).whatsNew;
    assert.deepEqual([first?.from, first?.to], ["1.0.127-2", "1.0.128-2"]);
    assert.deepEqual(first?.changelog.map((e) => `${e.version} ${e.description}`), ["1.0.128-2 Agent plugins 1.1", "1.0.128-1 Faster model picker", "1.0.128-0 Prefer your saved model"]);
    assert.deepEqual(first?.added.rpc, [{ name: "session.model.getSelectionCatalog", used: false }]);
    assert.deepEqual(copilotStatus({ ...opts, since: "1.0.126-4" }).whatsNew?.changelog.map((e) => e.version), ["1.0.128-2", "1.0.128-1", "1.0.128-0", "1.0.127"]);

    markReviewed(reviewFile, pkg, "1.0.128-2");
    assert.equal(copilotStatus(opts).whatsNew, null);

    // The release comes after its prereleases, and a note they already listed doesn't show again.
    cli(pkg, "1.0.128", sdk, { "1.0.128": [{ type: "added", description: "Agent plugins 1.1" }], "1.0.128-2": [{ type: "added", description: "Agent plugins 1.1" }] });
    assert.deepEqual(installed(pkg).slice(-2), ["1.0.128-2", "1.0.128"]);
    assert.deepEqual(copilotStatus(opts).whatsNew?.changelog, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reviews in a row show each release note once, and miss none that one review across them shows", () => {
  const dir = mkdtempSync(join(tmpdir(), "sy-copilot-"));
  const memory = "Reduce memory usage in alt-screen mode during long sessions";
  try {
    writeFileSync(join(dir, "changelog.json"), JSON.stringify({
      "1.0.14": [{ type: "added", description: "SDK clients answer elicitations" }, { type: "improved", description: "MCP registry lookups retry" }],
      "1.0.14-0": [{ type: "added", description: "SDK clients answer elicitations" }],
      "1.0.13": [{ type: "added", description: "Timeline picker for /rewind" }],
      "1.0.13-1": [{ type: "added", description: "Timeline picker for /rewind" }, { type: "improved", description: "MCP registry lookups retry" }],
      "1.0.12": [{ type: "improved", description: "Model picker shows reasoning effort" }],
      "0.0.412": [{ type: "improved", description: memory }],
      "0.0.411": [{ type: "added", description: "--alt-screen on and off" }, { type: "fixed", description: memory }],
      "0.0.411-1": [{ type: "fixed", description: memory }],
      "0.0.410": [{ type: "added", description: "Alt-screen mode" }],
    }));
    const notes = (from: string, to: string) => changelog(dir, from, to).map((e) => `${e.version} ${e.description}`);

    // 1.0.13's release leaves out a note from its prerelease, and 1.0.14's lists it.
    assert.deepEqual(notes("1.0.12", "1.0.13"), ["1.0.13 Timeline picker for /rewind"]);
    assert.deepEqual(notes("1.0.13", "1.0.14"), ["1.0.14 SDK clients answer elicitations", "1.0.14 MCP registry lookups retry"]);
    // A fix that a later release lists as an improvement.
    assert.deepEqual(notes("0.0.410", "0.0.411"), ["0.0.411 --alt-screen on and off"]);
    assert.deepEqual(notes("0.0.411", "0.0.412"), [`0.0.412 ${memory}`]);
    assert.deepEqual(notes("0.0.411-1", "0.0.412"), [`0.0.412 ${memory}`, "0.0.411 --alt-screen on and off"]);
    // With only one version installed there's nothing to compare against, so only its own notes.
    assert.deepEqual(changelog(dir, undefined, "1.0.13").map((e) => e.version), ["1.0.13"]);

    const versions = ["0.0.410", "0.0.411-1", "0.0.411", "0.0.412", "1.0.12", "1.0.13-1", "1.0.13", "1.0.14-0", "1.0.14"];
    const said = (from: string, to: string) => changelog(dir, from, to).map((e) => e.description);
    for (let i = 0; i < versions.length; i++) for (let j = i + 1; j < versions.length; j++) for (let k = j + 1; k < versions.length; k++) {
      const [a, b, c] = [versions[i], versions[j], versions[k]];
      const [first, second, whole] = [said(a, b), said(b, c), said(a, c)];
      assert.deepEqual(first.filter((d) => second.includes(d)), [], `${a} → ${b} → ${c} repeats a note`);
      assert.deepEqual(whole.filter((d) => !first.includes(d) && !second.includes(d)), [], `${a} → ${b} → ${c} misses a note`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("options on the shared session and client interfaces count, and unrelated interfaces don't", () => {
  const dir = mkdtempSync(join(tmpdir(), "sy-sdk-"));
  try {
    mkdirSync(join(dir, "generated"));
    writeFileSync(join(dir, "index.js"), "");
    writeFileSync(join(dir, "generated/session-events.d.ts"), "");
    writeFileSync(join(dir, "types.d.ts"), ["SessionOptionsBase", "ClientModelOptions", "CloudSessionOptions", "MessageOptions"].map((n) => `export interface ${n} {\n    a?: string;\n}`).join("\n"));
    assert.deepEqual(sdkSurface(dir).options, ["ClientModelOptions.a", "CloudSessionOptions.a", "SessionOptionsBase.a"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
