// Unit tests for the sendMessage retry in src/telegram.js: no network
// calls. The global fetch is stubbed per case, then restored.
// Usage: npm run test:telegram-retry
import { sendMessage } from "../src/telegram.js";

let failures = 0;
function check(label, ok, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${extra ? ` :: ${extra}` : ""}`);
  if (!ok) failures += 1;
}

const realFetch = globalThis.fetch;

function okResponse(payload = { ok: true, result: { message_id: 1 } }) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function errResponse(status, body = "error") {
  return {
    ok: false,
    status,
    json: async () => ({ ok: false }),
    text: async () => body,
  };
}

function withStubFetch(stub) {
  globalThis.fetch = stub;
}

function restoreFetch() {
  globalThis.fetch = realFetch;
}

const ARGS = { botToken: "test-token", chatId: 123, text: "Hello <b>world</b>" };

// 1. Two network errors, then success: resolves, 3 calls, message delivered.
{
  const calls = [];
  let n = 0;
  withStubFetch(async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    n += 1;
    if (n <= 2) throw new TypeError("fetch failed");
    return okResponse();
  });
  try {
    const out = await sendMessage(ARGS);
    check("retry network: resolves after 2 failures", out?.ok === true);
    check("retry network: fetch called 3 times", calls.length === 3, `got ${calls.length}`);
    check(
      "retry network: message delivered as HTML",
      calls[2]?.text === "Hello <b>world</b>" && calls[2]?.parse_mode === "HTML",
    );
  } catch (error) {
    check("retry network: resolves after 2 failures", false, error.message);
  } finally {
    restoreFetch();
  }
}

// 2. Network error every time: throws only after 3 attempts.
{
  const calls = [];
  withStubFetch(async () => {
    calls.push(1);
    throw new TypeError("fetch failed");
  });
  let threw = null;
  try {
    await sendMessage(ARGS);
  } catch (error) {
    threw = error;
  } finally {
    restoreFetch();
  }
  check("always failing: throws", threw instanceof TypeError);
  check("always failing: fetch called 3 times", calls.length === 3, `got ${calls.length}`);
}

// 3. Two HTTP 500s, then success: resolves, 3 calls.
{
  const calls = [];
  let n = 0;
  withStubFetch(async () => {
    calls.push(1);
    n += 1;
    return n <= 2 ? errResponse(500, "server error") : okResponse();
  });
  try {
    const out = await sendMessage(ARGS);
    check("retry 500: resolves after 2 failures", out?.ok === true);
    check("retry 500: fetch called 3 times", calls.length === 3, `got ${calls.length}`);
  } catch (error) {
    check("retry 500: resolves after 2 failures", false, error.message);
  } finally {
    restoreFetch();
  }
}

// 4. HTTP 400: plain-text fallback exactly once, no HTML retry.
{
  const calls = [];
  withStubFetch(async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    return calls.length === 1
      ? errResponse(400, "bad request")
      : okResponse({ ok: true, result: { message_id: 2 } });
  });
  try {
    const out = await sendMessage(ARGS);
    check("400 fallback: resolves via plain text", out?.ok === true);
    check("400 fallback: fetch called exactly twice", calls.length === 2, `got ${calls.length}`);
    check(
      "400 fallback: second call is plain text, tags stripped",
      calls[1]?.parse_mode === undefined && calls[1]?.text === "Hello world",
      JSON.stringify(calls[1]),
    );
  } catch (error) {
    check("400 fallback: resolves via plain text", false, error.message);
  } finally {
    restoreFetch();
  }
}

// 5. HTTP 401: no retry, throws after exactly 1 call.
{
  const calls = [];
  withStubFetch(async () => {
    calls.push(1);
    return errResponse(401, "unauthorized");
  });
  let threw = null;
  try {
    await sendMessage(ARGS);
  } catch (error) {
    threw = error;
  } finally {
    restoreFetch();
  }
  check("401: throws at once", threw?.message?.startsWith("Telegram 401"));
  check("401: fetch called once", calls.length === 1, `got ${calls.length}`);
}

// 6. HTTP 403: no retry, throws after exactly 1 call.
{
  const calls = [];
  withStubFetch(async () => {
    calls.push(1);
    return errResponse(403, "forbidden");
  });
  let threw = null;
  try {
    await sendMessage(ARGS);
  } catch (error) {
    threw = error;
  } finally {
    restoreFetch();
  }
  check("403: throws at once", threw?.message?.startsWith("Telegram 403"));
  check("403: fetch called once", calls.length === 1, `got ${calls.length}`);
}

if (failures > 0) {
  console.log(`\n${failures} FAILURES`);
  process.exit(1);
}
console.log("\nAll sendMessage retry tests passed.");
