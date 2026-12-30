const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { CliFail, AUTH_MESSAGE, withResumeHint } = require("../scripts/utils/runCommand");

const root = path.join(__dirname, "..");
const profileUrl = "https://www.tiktok.com/@username";
const videoUrl = "https://www.tiktok.com/@username/video/1234567890123456789";

function run(script, args) {
  return spawnSync(
    process.execPath,
    [path.join(root, "scripts/tiktok", script), ...args],
    {
      encoding: "utf8",
      env: { ...process.env, GUAIKEI_API_TOKEN: "" },
    },
  );
}

describe("runCommand helpers", () => {
  it("CliFail carries code / exit / request", () => {
    const fail = new CliFail(
      "INVALID_ARGS",
      "bad",
      2,
      { command: "search" },
      { stderr: false },
    );
    assert.equal(fail.name, "CliFail");
    assert.equal(fail.code, "INVALID_ARGS");
    assert.equal(fail.exitCode, 2);
    assert.equal(fail.stderr, false);
    assert.deepEqual(fail.request, { command: "search" });
  });

  it("AUTH_MESSAGE stays short and stable for envelopes", () => {
    assert.equal(
      AUTH_MESSAGE,
      "GUAIKEI_API_TOKEN 未配置或格式无效。须为 16-256 位字母、数字、下划线或连字符",
    );
    assert.equal(/guaikei\.com/i.test(AUTH_MESSAGE), false);
  });

  it("adds --id hint for TIMEOUT and NETWORK_ERROR when id exists", () => {
    const id = "123e4567-e89b-42d3-a456-426614174000";
    const req = { id };
    assert.match(
      withResumeHint({ code: "TIMEOUT", message: "任务仍在处理中, 请稍后重试" }, req),
      new RegExp(`--id ${id}`),
    );
    assert.match(
      withResumeHint(
        { code: "NETWORK_ERROR", message: "请求超时或连接被重置" },
        req,
      ),
      new RegExp(`--id ${id}`),
    );
  });

  it("does not add --id hint without id or for other codes", () => {
    assert.equal(
      withResumeHint(
        { code: "NETWORK_ERROR", message: "请求超时或连接被重置" },
        {},
      ),
      "请求超时或连接被重置",
    );
    assert.equal(
      withResumeHint(
        { code: "TASK_FAILED", message: "获取失败" },
        { id: "123e4567-e89b-42d3-a456-426614174000" },
      ),
      "获取失败",
    );
  });
});

describe("runCommand orchestration invariants", () => {
  it("search dry-run request is prepared.request (no ghost fields)", () => {
    const r = run("search-cli.js", ["--keyword", "AI", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    const json = JSON.parse(r.stdout);
    assert.equal(json.status, "dry_run");
    const keys = Object.keys(json.request).sort();
    assert.deepEqual(keys, [
      "command",
      "keyword",
      "keyword_raw",
      "limit",
      "sort",
      "time",
    ]);
    assert.equal("duration" in json.request, false);
    assert.equal("content" in json.request, false);
    assert.equal("category" in json.request, false);
    assert.equal("type" in json.request, false);
    assert.equal("publishTime" in json.request, false);
  });

  it("post dry-run request has no ghost fields", () => {
    const r = run("post-cli.js", ["--url", profileUrl, "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    const json = JSON.parse(r.stdout);
    const keys = Object.keys(json.request).sort();
    assert.deepEqual(keys, ["command", "limit", "sort", "url", "url_raw"]);
    assert.equal("duration" in json.request, false);
    assert.equal("keyword" in json.request, false);
  });

  it("comment dry-run request has no ghost fields", () => {
    const r = run("comment-cli.js", ["--url", videoUrl, "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    const json = JSON.parse(r.stdout);
    const keys = Object.keys(json.request).sort();
    assert.deepEqual(keys, ["command", "limit", "url", "url_raw"]);
    assert.equal("duration" in json.request, false);
    assert.equal("expired_at" in json.request, false);
  });

  it("validation failure short-circuits before AUTH_REQUIRED", () => {
    const r = run("post-cli.js", ["--url", videoUrl]);
    assert.notEqual(r.status, 0);
    const json = JSON.parse(r.stdout);
    assert.equal(json.error_code, "INVALID_URL");
    assert.notEqual(json.error_code, "AUTH_REQUIRED");
  });

  it("prepare success + empty token hits AUTH_REQUIRED not UNKNOWN", () => {
    const r = run("comment-cli.js", ["--url", videoUrl]);
    assert.equal(r.status, 3);
    const json = JSON.parse(r.stdout);
    assert.equal(json.error_code, "AUTH_REQUIRED");
    assert.equal(json.message, AUTH_MESSAGE);
  });
});
