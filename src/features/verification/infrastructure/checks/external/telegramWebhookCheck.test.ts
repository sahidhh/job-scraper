import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { telegramWebhookCheck } from "./telegramWebhookCheck";

describe("telegramWebhookCheck", () => {
  const envBackup = { ...process.env };

  beforeEach(() => {
    process.env = { ...envBackup };
    delete process.env.NOTIFY_MODE;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.APP_URL;
    delete process.env.TELEGRAM_CALLBACK_SECRET;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = envBackup;
  });

  it("passes as not applicable when NOTIFY_MODE is individual", async () => {
    process.env.NOTIFY_MODE = "individual";
    const outcome = await telegramWebhookCheck().run();
    expect(outcome.status).toBe("pass");
    expect(outcome.summary).toContain("Not applicable");
  });

  it("warns when NOTIFY_MODE=cards and APP_URL or TELEGRAM_CALLBACK_SECRET is missing", async () => {
    process.env.NOTIFY_MODE = "cards";
    process.env.TELEGRAM_BOT_TOKEN = "bot-tok";

    const outcome = await telegramWebhookCheck().run();
    expect(outcome.status).toBe("warning");
    expect(outcome.summary).toContain("NOTIFY_MODE=cards");
    expect(outcome.summary).toContain("APP_URL");
    expect(outcome.summary).toContain("TELEGRAM_CALLBACK_SECRET");
  });

  it("warns when NOTIFY_MODE=cards and Telegram getWebhookInfo returns empty url", async () => {
    process.env.NOTIFY_MODE = "cards";
    process.env.TELEGRAM_BOT_TOKEN = "bot-tok";
    process.env.APP_URL = "https://job-scraper-liart.vercel.app";
    process.env.TELEGRAM_CALLBACK_SECRET = "secret-123";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, result: { url: "" } }), { status: 200 })),
    );

    const outcome = await telegramWebhookCheck().run();
    expect(outcome.status).toBe("warning");
    expect(outcome.summary).toContain("No webhook is registered");
  });

  it("passes when NOTIFY_MODE=cards and getWebhookInfo matches APP_URL/api/telegram/webhook", async () => {
    process.env.NOTIFY_MODE = "cards";
    process.env.TELEGRAM_BOT_TOKEN = "bot-tok";
    process.env.APP_URL = "https://job-scraper-liart.vercel.app/";
    process.env.TELEGRAM_CALLBACK_SECRET = "secret-123";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ ok: true, result: { url: "https://job-scraper-liart.vercel.app/api/telegram/webhook" } }),
          { status: 200 },
        ),
      ),
    );

    const outcome = await telegramWebhookCheck().run();
    expect(outcome.status).toBe("pass");
    expect(outcome.summary).toContain("https://job-scraper-liart.vercel.app/api/telegram/webhook");
  });
});
