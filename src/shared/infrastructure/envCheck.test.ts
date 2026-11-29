import { afterEach, describe, expect, it } from "vitest";
import { checkRequiredVar, checkWebhookEnvVars } from "./envCheck";

describe("checkRequiredVar", () => {
  const keys = ["TEST_PRIMARY_KEY", "TEST_LEGACY_KEY"];

  afterEach(() => {
    for (const key of keys) {
      delete process.env[key];
    }
  });

  it("passes with primary key detail when primary is set", () => {
    process.env.TEST_PRIMARY_KEY = "sb_publishable_123";
    expect(checkRequiredVar("TEST_PRIMARY_KEY", "TEST_LEGACY_KEY")).toEqual({
      status: "pass",
      label: "TEST_PRIMARY_KEY",
      detail: "set",
    });
  });

  it("passes with legacy fallback detail when only the legacy alias is set", () => {
    process.env.TEST_LEGACY_KEY = "eyJ-legacy";
    expect(checkRequiredVar("TEST_PRIMARY_KEY", "TEST_LEGACY_KEY")).toEqual({
      status: "pass",
      label: "TEST_PRIMARY_KEY",
      detail: "set via TEST_LEGACY_KEY (legacy)",
    });
  });

  it("fails cleanly when neither primary nor legacy alias is set", () => {
    expect(checkRequiredVar("TEST_PRIMARY_KEY")).toEqual({
      status: "fail",
      label: "TEST_PRIMARY_KEY",
      detail: "missing (required)",
    });
    expect(checkRequiredVar("TEST_PRIMARY_KEY", "TEST_LEGACY_KEY")).toEqual({
      status: "fail",
      label: "TEST_PRIMARY_KEY",
      detail: "missing (required; legacy TEST_LEGACY_KEY also unset)",
    });
  });
});

describe("checkWebhookEnvVars", () => {
  afterEach(() => {
    delete process.env.NOTIFY_MODE;
    delete process.env.APP_URL;
    delete process.env.TELEGRAM_CALLBACK_SECRET;
  });

  it("treats APP_URL and TELEGRAM_CALLBACK_SECRET as optional when NOTIFY_MODE is individual", () => {
    process.env.NOTIFY_MODE = "individual";
    const results = checkWebhookEnvVars();
    expect(results.map((r) => [r.label, r.status])).toEqual([
      ["APP_URL", "warning"],
      ["TELEGRAM_CALLBACK_SECRET", "warning"],
    ]);
  });

  it("fails when NOTIFY_MODE is cards or digest and webhook vars are missing", () => {
    for (const mode of ["cards", "digest"]) {
      process.env.NOTIFY_MODE = mode;
      const results = checkWebhookEnvVars();
      expect(results.map((r) => [r.label, r.status])).toEqual([
        ["APP_URL", "fail"],
        ["TELEGRAM_CALLBACK_SECRET", "fail"],
      ]);
    }
  });

  it("passes when NOTIFY_MODE=cards and both vars are set", () => {
    process.env.NOTIFY_MODE = "cards";
    process.env.APP_URL = "https://job-scraper-liart.vercel.app";
    process.env.TELEGRAM_CALLBACK_SECRET = "secret";
    const results = checkWebhookEnvVars();
    expect(results.map((r) => r.status)).toEqual(["pass", "pass"]);
  });
});
