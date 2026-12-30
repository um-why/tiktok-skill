const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const {
  buildEnvelope,
  envelopeErrorCode,
  ERROR_CODES,
  HTTP_CODE_PATTERN,
} = require("../scripts/utils/output");
const { passesNodeEngine, skillVersion, httpsStatusOk, DOCTOR_PROBE_PATHS } = require("../scripts/utils/cliGates");
const pkg = require("../package.json");

const root = path.join(__dirname, "..");
const profileUrl = "https://www.tiktok.com/@username";
const videoUrl = "https://www.tiktok.com/@username/video/1234567890123456789";
const awemeId = "1234567890123456789";

function runCli(script, args, env = {}) {
  return spawnSync(
    process.execPath,
    [path.join(root, "scripts/tiktok", script), ...args],
    {
      encoding: "utf8",
      env: { ...process.env, GUAIKEI_API_TOKEN: "", ...env },
    },
  );
}

function parseStdout(r) {
  const text = String(r.stdout || "").trim();
  assert.ok(text, `expected JSON stdout, stderr=${r.stderr}`);
  return JSON.parse(text);
}

describe("buildEnvelope / skillVersion", () => {
  it("includes skill_version metadata", () => {
    const env = buildEnvelope({
      status: "dry_run",
      errorCode: "DRY_RUN_OK",
      message: "ok",
      request: { command: "search" },
      startTime: Date.now(),
    });
    assert.equal(env.status, "dry_run");
    assert.equal(env.error_code, "DRY_RUN_OK");
    assert.equal(env.metadata.skill_version, pkg.version);
  });

  it("skillVersion matches package.json", () => {
    assert.equal(skillVersion(), pkg.version);
  });

  it("passesNodeEngine accepts engine floor", () => {
    assert.equal(passesNodeEngine("16.14.0", 16, 14), true);
    assert.equal(passesNodeEngine("16.13.0", 16, 14), false);
    assert.equal(passesNodeEngine("18.0.0", 16, 14), true);
  });

  it("envelopeErrorCode hides internal numeric codes", () => {
    assert.equal(envelopeErrorCode("1"), "API_ERROR");
    assert.equal(envelopeErrorCode(1), "API_ERROR");
    assert.equal(envelopeErrorCode("12"), "API_ERROR");
    assert.equal(envelopeErrorCode("TIMEOUT"), "TIMEOUT");
    assert.equal(envelopeErrorCode("API_ERROR"), "API_ERROR");
    assert.equal(envelopeErrorCode(""), "UNKNOWN");
    assert.equal(envelopeErrorCode(undefined), "UNKNOWN");
    assert.equal(envelopeErrorCode("HTTP_418"), "HTTP_418");
    assert.equal(envelopeErrorCode("HTTP_5xx"), "HTTP_5xx");
    assert.equal(envelopeErrorCode("ENOENT"), "UNKNOWN");
    assert.equal(envelopeErrorCode("PATH_INVALID"), "UNKNOWN");
  });

  it("matches the envelope schema", () => {
    const schema = require("../assets/output_envelope.schema.json");
    const [stable, http] = schema.properties.error_code.anyOf;
    assert.deepEqual(stable.enum, ERROR_CODES);
    assert.equal(http.pattern, HTTP_CODE_PATTERN);
    assert.equal(schema.properties.request.additionalProperties, false);
  });

  it("covers every command's request keys in the envelope schema", () => {
    const schema = require("../assets/output_envelope.schema.json");
    const allowed = schema.properties.request.properties;
    const runs = {
      search: ["--keyword", "AI", "--region", "JP"],
      post: ["--url", profileUrl],
      comment: ["--url", videoUrl],
    };
    for (const [name, args] of Object.entries(runs)) {
      const r = runCli(`${name}-cli.js`, [...args, "--dry-run"]);
      assert.equal(r.status, 0, `${name}: ${r.stdout}`);
      for (const key of Object.keys(parseStdout(r).request)) {
        assert.ok(allowed[key], `${name}: ${key}`);
      }
    }
  });
});

describe("cli --doctor envelope", () => {
  it("emits unified envelope fields", () => {
    const r = runCli("search-cli.js", ["--doctor"], {
      GUAIKEI_API_TOKEN: "abcdefghijklmnop",
    });
    const json = parseStdout(r);
    assert.equal(typeof json.timestamp, "string");
    assert.equal(typeof json.metadata.skill_version, "string");
    assert.equal(typeof json.metadata.runtime_version, "string");
    assert.equal(typeof json.metadata.execution_time, "number");
    assert.equal(json.request.command, "search");
    assert.equal(json.request.mode, "doctor");
    assert.equal(json.results, null);
    assert.equal(typeof json.metadata.doctor.ok, "boolean");
    assert.equal(json.metadata.doctor.checks.token.verified, false);
    if (json.metadata.doctor.ok) {
      assert.equal(r.status, 0);
      assert.equal(json.status, "success");
      assert.equal(json.error_code, "OK");
      assert.match(json.message, /未验证 TOKEN 有效性/);
    } else {
      assert.equal(r.status, 1);
      assert.equal(json.status, "error");
      assert.equal(json.error_code, "DOCTOR_FAIL");
    }
  });

  it("httpsStatusOk accepts 2xx/3xx and rejects 404", () => {
    assert.equal(httpsStatusOk(200), true);
    assert.equal(httpsStatusOk(301), true);
    assert.equal(httpsStatusOk(404), false);
    assert.equal(httpsStatusOk(500), false);
  });

  it("DOCTOR_PROBE_PATHS covers search/post/comment", () => {
    assert.deepEqual(Object.keys(DOCTOR_PROBE_PATHS).sort(), [
      "comment",
      "post",
      "search",
    ]);
    assert.equal(DOCTOR_PROBE_PATHS.search, "/api/tiktok/search/info");
  });

  it("records the probed info path and treats 404 as https failure", () => {
    const r = runCli("search-cli.js", ["--doctor"]);
    const json = parseStdout(r);
    assert.equal(
      json.metadata.doctor.checks.https.path,
      "/api/tiktok/search/info",
    );
    if (json.metadata.doctor.checks.https.ok) {
      assert.match(json.metadata.doctor.checks.https.detail, /^HTTP [23]\d\d$/);
    } else if (/^HTTP \d+$/.test(json.metadata.doctor.checks.https.detail)) {
      assert.equal(
        httpsStatusOk(
          Number(json.metadata.doctor.checks.https.detail.slice(5)),
        ),
        false,
      );
    }
  });

  it("fails with DOCTOR_FAIL when TOKEN is missing", () => {
    const r = runCli("search-cli.js", ["--doctor"], { GUAIKEI_API_TOKEN: "" });
    assert.equal(r.status, 1);
    const json = parseStdout(r);
    assert.equal(json.status, "error");
    assert.equal(json.error_code, "DOCTOR_FAIL");
    assert.equal(json.results, null);
    assert.equal(json.metadata.doctor.checks.token.ok, false);
  });
});

describe("cli --version / --doctor exclusivity", () => {
  const cases = [
    ["--json-args", '{"keyword":"AI"}', "--version"],
    ['--json-args={"keyword":"AI"}', "-V"],
    ["--doctor", "--json-args", '{"keyword":"AI"}'],
    ["--doctor", "--dry-run"],
    ["--version", "--doctor"],
    ["--keyword", "AI", "--version"],
  ];
  for (const args of cases) {
    it(`rejects ${args.join(" ")}`, () => {
      const r = runCli("search-cli.js", args);
      assert.equal(r.status, 2);
      const json = parseStdout(r);
      assert.equal(json.error_code, "INVALID_ARGS");
      assert.match(json.message, /混用/);
    });
  }

  it("treats --version after -- as a positional keyword", () => {
    const r = runCli("search-cli.js", ["--dry-run", "--", "--version"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(parseStdout(r).request.keyword, "--version");
  });
});

describe("cli empty result saving", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const mock = `
    const https = require("https");
    const { EventEmitter } = require("events");
    https.request = (_o, cb) => {
      const req = new EventEmitter();
      req.write = () => {};
      req.destroy = () => {};
      req.end = () => setImmediate(() => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.setEncoding = () => {};
        cb(res);
        res.emit("data", JSON.stringify({ errcode: 0, data: [] }));
        res.emit("end");
      });
      return req;
    };`;

  function run(extraArgs, enableLog) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tiktok-empty-"));
    try {
      const argv = [
        path.join(root, "scripts/tiktok/search-cli.js"),
        "--id",
        "123e4567-e89b-42d3-a456-426614174000",
        ...extraArgs,
      ];
      const r = spawnSync(
        process.execPath,
        ["-e", `${mock}\nprocess.argv = [process.argv[0], ...${JSON.stringify(argv)}]; require(process.argv[1]);`],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            GUAIKEI_API_TOKEN: "abcdefghijklmnop",
            GUAIKEI_ENABLE_LOG: enableLog,
            TEMP: tmp,
            TMP: tmp,
            TMPDIR: tmp,
          },
        },
      );
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.status, "empty");
      const logs = path.join(tmp, "tiktok-guaikei", "logs");
      const files = fs.existsSync(logs)
        ? fs.readdirSync(logs).flatMap((d) => fs.readdirSync(path.join(logs, d)).map((f) => path.join(logs, d, f)))
        : [];
      return { out, saved: files.map((f) => JSON.parse(fs.readFileSync(f, "utf8"))) };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  it("saves the same empty envelope with --save or GUAIKEI_ENABLE_LOG=1", () => {
    for (const { out, saved } of [run(["--save"], ""), run([], "1")]) {
      assert.equal(saved.length, 1);
      assert.deepEqual(saved[0], out);
    }
  });

  it("does not save by default", () => {
    assert.equal(run([], "").saved.length, 0);
  });
});

describe("cli stderr", () => {
  it("omits banner and color codes when stderr is piped", () => {
    for (const args of [["--keyword", "AI", "--dry-run"], ["--keyword", "AI"]]) {
      const r = runCli("search-cli.js", args);
      assert.match(r.stderr, /\[INFO\]/);
      assert.doesNotMatch(r.stderr, /\x1b\[|╔/);
    }
  });
});

describe("cli --version", () => {
  for (const script of ["search-cli.js", "post-cli.js", "comment-cli.js"]) {
    it(`${script} --version`, () => {
      const r = runCli(script, ["--version"]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), pkg.version);
    });
  }
});

describe("cli dry-run success (runCommand rewrite)", () => {
  it("search keeps normalized fields in request", () => {
    const r = runCli("search-cli.js", [
      "--keyword",
      "  AI  ",
      "--sort",
      "1",
      "--time",
      "90",
      "--limit",
      "5",
      "--dry-run",
    ]);
    assert.equal(r.status, 0, r.stderr);
    const json = parseStdout(r);
    assert.equal(json.status, "dry_run");
    assert.equal(json.error_code, "DRY_RUN_OK");
    assert.equal(json.request.command, "search");
    assert.equal(json.request.keyword_raw, "  AI  ");
    assert.equal(json.request.keyword, "AI");
    assert.equal(json.request.sort, 1);
    assert.equal(json.request.time, 90);
    assert.equal(json.request.limit, 5);
    assert.equal("region" in json.request, false);
    assert.equal("duration" in json.request, false);
    assert.equal(json.metadata.skill_version, pkg.version);
  });

  it("search --region dry-run keeps canonical region", () => {
    const r = runCli("search-cli.js", [
      "--keyword",
      "AI",
      "--region",
      "jp",
      "--limit",
      "10",
      "--dry-run",
    ]);
    assert.equal(r.status, 0, r.stderr);
    const json = parseStdout(r);
    assert.equal(json.status, "dry_run");
    assert.equal(json.request.region, "JP");
  });

  it("search --region UK dry-run aliases to GB", () => {
    const r = runCli("search-cli.js", [
      "--keyword",
      "AI",
      "--region",
      "UK",
      "--dry-run",
    ]);
    assert.equal(r.status, 0, r.stderr);
    const json = parseStdout(r);
    assert.equal(json.request.region, "GB");
  });

  it("search --json-args dry-run", () => {
    const r = runCli("search-cli.js", [
      "--json-args",
      JSON.stringify({
        keyword: "AI tutorial",
        sort: 1,
        time: 180,
        region: "GB",
        limit: 8,
        dry_run: true,
      }),
    ]);
    assert.equal(r.status, 0, r.stderr);
    const json = parseStdout(r);
    assert.equal(json.status, "dry_run");
    assert.equal(json.request.keyword, "AI tutorial");
    assert.equal(json.request.sort, 1);
    assert.equal(json.request.time, 180);
    assert.equal(json.request.region, "GB");
    assert.equal(json.request.limit, 8);
  });

  it("post dry-run resolves profile url and keeps sort default 0", () => {
    const r = runCli("post-cli.js", [
      "--url",
      "username",
      "--limit",
      "20",
      "--dry-run",
    ]);
    assert.equal(r.status, 0, r.stderr);
    const json = parseStdout(r);
    assert.equal(json.request.command, "post");
    assert.equal(json.request.url_raw, "username");
    assert.equal(json.request.url, profileUrl);
    assert.equal(json.request.sort, 0);
    assert.equal(json.request.limit, 20);
    assert.ok(Array.isArray([]) && !("note" in json.request));
  });

  it("post dry-run accepts canonical profile url and sort 1", () => {
    const r = runCli("post-cli.js", [
      "--url",
      profileUrl,
      "--sort",
      "1",
      "--limit",
      "10",
      "--dry-run",
    ]);
    assert.equal(r.status, 0, r.stderr);
    const json = parseStdout(r);
    assert.equal(json.request.url, profileUrl);
    assert.equal(json.request.sort, 1);
    assert.equal(json.request.limit, 10);
  });

  it("comment dry-run resolves video url", () => {
    const r = runCli("comment-cli.js", [
      "--url",
      videoUrl,
      "--limit",
      "40",
      "--dry-run",
    ]);
    assert.equal(r.status, 0, r.stderr);
    const json = parseStdout(r);
    assert.equal(json.request.command, "comment");
    assert.equal(json.request.url, videoUrl);
    assert.equal(json.request.url_raw, videoUrl);
    assert.equal(json.request.limit, 40);
  });

  it("comment dry-run accepts numeric aweme_id", () => {
    const r = runCli("comment-cli.js", ["--url", awemeId, "--limit", "5", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    const json = parseStdout(r);
    assert.equal(json.request.url, awemeId);
    assert.equal(json.request.limit, 5);
  });
});

describe("cli validate-before-task (fail-fast)", () => {
  it("empty argv → INVALID_ARGS exit 2", () => {
    const r = runCli("search-cli.js", []);
    assert.equal(r.status, 2);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_ARGS");
    assert.match(json.message, /缺少命令参数/);
  });

  it("illegal search enum → INVALID_ARGS", () => {
    const r = runCli("search-cli.js", [
      "--keyword",
      "AI",
      "--sort",
      "9",
      "--dry-run",
    ]);
    assert.equal(r.status, 2);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_ARGS");
    assert.equal(json.request.command, "search");
  });

  it("illegal search region → INVALID_ARGS", () => {
    const r = runCli("search-cli.js", [
      "--keyword",
      "AI",
      "--region",
      "XX",
      "--dry-run",
    ]);
    assert.equal(r.status, 2);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_ARGS");
    assert.match(json.message, /ISO 3166-1|region/i);
  });

  it("search time 2 is not two days → INVALID_ARGS", () => {
    const r = runCli("search-cli.js", [
      "--keyword",
      "AI",
      "--time",
      "2",
      "--dry-run",
    ]);
    assert.equal(r.status, 2);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_ARGS");
  });

  it("invalid keyword → INVALID_KEYWORD exit 2 (no dry_run success)", () => {
    const r = runCli("search-cli.js", ["--keyword", "bad<", "--dry-run"]);
    assert.equal(r.status, 2);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_KEYWORD");
    assert.equal(json.request.keyword_raw, "bad<");
    assert.match(json.message, /不能包含/);
  });

  it("post video url rejected as profile → INVALID_URL", () => {
    const r = runCli("post-cli.js", ["--url", videoUrl, "--dry-run"]);
    assert.equal(r.status, 1);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_URL");
    assert.equal(json.request.command, "post");
  });

  it("post illegal limit 0 → INVALID_ARGS", () => {
    const r = runCli("post-cli.js", [
      "--url",
      profileUrl,
      "--limit",
      "0",
      "--dry-run",
    ]);
    assert.equal(r.status, 2);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_ARGS");
  });

  it("comment profile url rejected as video → INVALID_URL", () => {
    const r = runCli("comment-cli.js", ["--url", profileUrl, "--dry-run"]);
    assert.equal(r.status, 1);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_URL");
    assert.match(json.message, /博主主页/);
  });

  it("comment illegal limit → INVALID_ARGS", () => {
    const r = runCli("comment-cli.js", [
      "--url",
      videoUrl,
      "--limit",
      "-1",
      "--dry-run",
    ]);
    assert.equal(r.status, 2);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_ARGS");
  });

  it("missing token without dry-run → AUTH_REQUIRED exit 3", () => {
    const r = runCli("search-cli.js", ["--keyword", "AI"], {
      GUAIKEI_API_TOKEN: "",
    });
    assert.equal(r.status, 3);
    const json = parseStdout(r);
    assert.equal(json.error_code, "AUTH_REQUIRED");
    assert.equal(json.request.command, "search");
    assert.equal(json.request.keyword, "AI");
    assert.match(json.message, /GUAIKEI_API_TOKEN/);
    assert.equal(/guaikei\.com/.test(json.message), false);
  });

  it("missing keyword without --id → INVALID_ARGS", () => {
    const r = runCli("search-cli.js", ["--limit", "10", "--dry-run"]);
    assert.equal(r.status, 2);
    const json = parseStdout(r);
    assert.equal(json.error_code, "INVALID_ARGS");
    assert.match(json.message, /缺少必填参数/);
  });

  it("post missing token without dry-run → AUTH_REQUIRED exit 3", () => {
    const r = runCli("post-cli.js", ["--url", profileUrl]);
    assert.equal(r.status, 3);
    const json = parseStdout(r);
    assert.equal(json.error_code, "AUTH_REQUIRED");
    assert.equal(json.request.command, "post");
    assert.equal(json.request.url, profileUrl);
  });

  it("comment missing token without dry-run → AUTH_REQUIRED exit 3", () => {
    const r = runCli("comment-cli.js", ["--url", videoUrl]);
    assert.equal(r.status, 3);
    const json = parseStdout(r);
    assert.equal(json.error_code, "AUTH_REQUIRED");
    assert.equal(json.request.command, "comment");
    assert.equal(json.request.url, videoUrl);
  });
});
