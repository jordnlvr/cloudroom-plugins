import assert from "node:assert/strict";
import { test } from "node:test";
import { humanizeError, parseDurationMs, redactIds, summarizeAssistantText } from "./format.ts";

test("redacts real opaque ID families, UUIDs, and terminal controls without stripping ordinary words", () => {
  const text = "Ready (thr_abc-12), [auto_p_0cldienow], arun_abc123 proj_xrqgijwi5d env_mh36gwqvnh " +
    "821e5ffc-76a3-4a70-be6f-3b11a9093c2e\x1b[31m now.";
  assert.equal(redactIds(text), "Ready, now.");
  assert.equal(redactIds("  Review thread-safe auto-scaling and environment settings.  "),
    "Review thread-safe auto-scaling and environment settings.");
  assert.equal(redactIds("Enable auto_merge on the PR"), "Enable auto_merge on the PR");
  assert.equal(redactIds("Set env_file and proj_name in config"), "Set env_file and proj_name in config");
  assert.equal(redactIds("Copy .env_local to prod"), "Copy .env_local to prod");
  assert.equal(redactIds('Thread "thr_private" needs input.'), "Thread needs input.");
  assert.equal(redactIds("Open _thr_private_ for the result."), "Open for the result.");
});

test("summarizes the first meaningful plain line after a code fence", () => {
  const markdown = ["", "### thr_one", "~~~ts", "const internal = 42;", "~~~", "",
    "> - **Shipped** [the draft](https://example.com/a_(b)) to proj_123456.", "Ignore this."].join("\r\n");
  assert.equal(summarizeAssistantText(markdown), "Shipped the draft to.");
  assert.equal(summarizeAssistantText("~~~\nsecret"), "");
  assert.equal(summarizeAssistantText(null), "");
  assert.equal(summarizeAssistantText("**" + "A".repeat(220) + "**"), "A".repeat(179) + "…");
  assert.equal(summarizeAssistantText("Ready for thr_example."), "Ready for.");
});

test("parses whole-minute and whole-hour durations within the one-minute to 24-hour bounds", () => {
  for (const [input, expected] of [["1m", 60_000], ["15m", 900_000], [" 2H ", 7_200_000], ["24h", 86_400_000],
    ["1440m", 86_400_000], ["0m", null], ["1441m", null], ["25h", null], ["1.5h", null], ["1h30m", null],
    ["null", null], ["5m extra", null]] as const) {
    assert.equal(parseDurationMs(input), expected, input);
  }
});

test("humanizes classified and fallback errors without echoing a stack, URL, or ID", () => {
  assert.equal(humanizeError("internal thr_secret", "rate-limit"), "The provider rate limit was reached.");
  assert.equal(humanizeError("Request returned 401"), "The provider declined authentication or access.");
  assert.equal(humanizeError("Socket timed out"), "The connection to the provider failed.");
  assert.equal(humanizeError("Some error\n    at https://example.com/private/thr_hidden"),
    "The thread failed. Open it for details.");
  assert.equal(humanizeError(undefined), "The thread failed. Open it for details.");
});
