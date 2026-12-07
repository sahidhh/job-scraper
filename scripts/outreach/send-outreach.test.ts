import { createServer as createHttpServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildRawMimeMessage,
  connectTcpWithOptionalProxy,
  dotStuffSmtp,
  filterDrafts,
  loadEnvFile,
  parseCliArgs,
  recordLedgerEntry,
  type OutreachDraft,
  type SendLedger,
} from "./send-outreach";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "send-outreach-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("send-outreach", () => {
  it("deduplicates by recipientEmail while preserving legacy draftId keys in ledger", () => {
    const ledger: SendLedger = {
      updatedAt: null,
      entries: {
        "g1-01": {
          draftId: "g1-01",
          recipientEmail: "old@example.com",
          companyName: "Old Co",
          subject: "Old",
          messageId: "<old@gmail.com>",
          status: "sent",
          transport: "smtp",
          timestamp: "2026-11-17T00:00:00Z",
        },
      },
    };

    const drafts: OutreachDraft[] = [
      {
        draftId: "g1-01",
        group: 1,
        companyName: "New Co",
        recipientEmail: "new@example.com",
        attachmentPath: "resume.pdf",
        subject: "Hi",
        body: "Body",
      },
      {
        draftId: "g1-02",
        group: 1,
        companyName: "Old Co",
        recipientEmail: "OLD@EXAMPLE.COM",
        attachmentPath: "resume.pdf",
        subject: "Dup",
        body: "Body",
      },
    ];

    const selected = filterDrafts(drafts, ledger, null, new Set(), null);
    expect(selected.map((d) => d.recipientEmail)).toEqual(["new@example.com"]);

    const dir = makeTempDir();
    const ledgerPath = join(dir, "send-ledger.json");
    recordLedgerEntry(ledger, ledgerPath, selected[0]!, "<new@gmail.com>", "sent", "smtp");
    expect(ledger.entries["g1-01"]?.recipientEmail).toBe("old@example.com");
    expect(ledger.entries["new@example.com"]?.draftId).toBe("g1-01");
  });

  it("builds multipart MIME with PDF attachment and dot-stuffs leading periods", () => {
    const dir = makeTempDir();
    const pdfPath = join(dir, "resume.pdf");
    writeFileSync(pdfPath, Buffer.from("%PDF-1.4\nhello\n"));

    const { raw, messageId } = buildRawMimeMessage(
      {
        draftId: "g1-01",
        group: 1,
        companyName: "Acme",
        recipientEmail: "hr@acme.com",
        attachmentPath: "resume.pdf",
        subject: "Role — Engineer",
        body: "Hi team,\n\nI'm applying.\n",
      },
      "Sahidhullah H",
      "sahidhullah@gmail.com",
      dir,
    );

    expect(messageId).toMatch(/^<\d+\.[0-9a-f]+@gmail\.com>$/);
    expect(raw).toContain("Content-Type: multipart/mixed;");
    expect(raw).toContain('Content-Disposition: attachment; filename="Sahidhullah-H-Resume.pdf"');
    expect(raw).toContain("Subject: =?UTF-8?B?");
    expect(dotStuffSmtp(".leading\r\nok")).toBe("..leading\r\nok");
  });

  it("loads env files and parses CLI arguments", () => {
    const dir = makeTempDir();
    const envPath = join(dir, ".env.outreach");
    writeFileSync(envPath, '# comment\nGMAIL_USER="test@gmail.com"\nGMAIL_APP_PASSWORD=abcd\n');

    expect(loadEnvFile(envPath)).toEqual({
      GMAIL_USER: "test@gmail.com",
      GMAIL_APP_PASSWORD: "abcd",
    });

    const opts = parseCliArgs(["--send", "--group", "2", "--id", "g2-01, g2-02", "--jitter-min", "8", "--jitter-max", "18"]);
    expect(opts.mode).toBe("send");
    expect(opts.group).toBe(2);
    expect([...opts.idsFilter]).toEqual(["g2-01", "g2-02"]);
    expect(opts.jitterMin).toBe(8);
    expect(opts.jitterMax).toBe(18);
  });

  it("tunnels TCP through HTTP CONNECT proxy when HTTPS_PROXY is set", async () => {
    const echoServer = createTcpServer((sock) => {
      sock.write("220 mock smtp\r\n");
      sock.end();
    });
    await new Promise<void>((res) => echoServer.listen(0, "127.0.0.1", () => res()));
    const echoPort = (echoServer.address() as { port: number }).port;

    const proxyServer = createHttpServer();
    proxyServer.on("connect", (req, clientSock) => {
      const [, portStr] = (req.url ?? "").split(":");
      const target = createConnection(Number(portStr), "127.0.0.1", () => {
        clientSock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        target.pipe(clientSock);
        clientSock.pipe(target);
      });
    });
    await new Promise<void>((res) => proxyServer.listen(0, "127.0.0.1", () => res()));
    const proxyPort = (proxyServer.address() as { port: number }).port;

    try {
      const sock = await connectTcpWithOptionalProxy(
        "127.0.0.1",
        echoPort,
        `http://127.0.0.1:${proxyPort}`,
      );
      const data = await new Promise<string>((res) => {
        sock.once("data", (buf) => res(buf.toString("utf8")));
      });
      expect(data).toBe("220 mock smtp\r\n");
      sock.destroy();
    } finally {
      proxyServer.close();
      echoServer.close();
    }
  });
});
