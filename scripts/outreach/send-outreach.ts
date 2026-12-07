import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import * as net from "node:net";
import { dirname, resolve } from "node:path";
import * as tls from "node:tls";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../..");
const DEFAULT_ENV_PATH = resolve(REPO_ROOT, ".env.outreach");
const DEFAULT_INPUT_PATH = resolve(REPO_ROOT, "reports/outreach/outreach-ready.json");
const DEFAULT_LEDGER_PATH = resolve(REPO_ROOT, "reports/outreach/send-ledger.json");
const PLACEHOLDER_PASSWORD = "PUT_YOUR_16_CHAR_APP_PASSWORD_HERE";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface OutreachDraft {
  draftId: string;
  group: number;
  companyName: string;
  recipientEmail: string;
  attachmentPath: string;
  subject: string;
  body: string;
}

export interface LedgerEntry {
  draftId: string;
  recipientEmail: string;
  companyName: string;
  subject: string;
  messageId: string;
  status: string;
  transport: string;
  timestamp: string;
}

export interface SendLedger {
  updatedAt: string | null;
  entries: Record<string, LedgerEntry>;
}

export interface CliOptions {
  mode: "dry-run" | "draft" | "send";
  inputPath: string;
  envPath: string;
  ledgerPath: string;
  limit: number | null;
  group: number | null;
  idsFilter: Set<string>;
  jitterMin: number;
  jitterMax: number;
}

export function loadEnvFile(envPath: string): Record<string, string> {
  const values: Record<string, string> = {};
  if (!existsSync(envPath)) return values;
  for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    values[key] = val;
  }
  return values;
}

export function loadLedger(ledgerPath: string): SendLedger {
  if (!existsSync(ledgerPath)) {
    return { updatedAt: null, entries: {} };
  }
  return JSON.parse(readFileSync(ledgerPath, "utf8")) as SendLedger;
}

export function saveLedger(ledgerPath: string, ledger: SendLedger): void {
  ledger.updatedAt = new Date().toISOString();
  mkdirSync(dirname(ledgerPath), { recursive: true });
  writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
}

export function filterDrafts(
  drafts: readonly OutreachDraft[],
  ledger: SendLedger,
  group: number | null,
  idsFilter: ReadonlySet<string>,
  limit: number | null,
): OutreachDraft[] {
  const sentEmails = new Set(
    Object.values(ledger.entries ?? {})
      .filter((entry) => entry.status === "sent")
      .map((entry) => (entry.recipientEmail ?? "").trim().toLowerCase())
      .filter(Boolean),
  );

  const selected: OutreachDraft[] = [];
  for (const draft of drafts) {
    const draftId = String(draft.draftId);
    const recipient = String(draft.recipientEmail).trim();
    if (group !== null && Number(draft.group) !== group) continue;
    if (idsFilter.size > 0 && !idsFilter.has(draftId)) continue;
    // Key deduplication on recipientEmail rather than draftId because each
    // prepare-outreach-groups run restarts draftId numbering at g1-01..g3-NN.
    if (sentEmails.has(recipient.toLowerCase())) continue;
    selected.push(draft);
  }

  if (limit !== null && limit >= 0) {
    return selected.slice(0, limit);
  }
  return selected;
}

export function recordLedgerEntry(
  ledger: SendLedger,
  ledgerPath: string,
  draft: OutreachDraft,
  messageId: string,
  status: string,
  transport: string,
): void {
  // Key by normalized recipientEmail so subsequent batches don't overwrite prior g1-01..g3-NN entries.
  const entryKey = draft.recipientEmail.trim().toLowerCase();
  if (!ledger.entries) ledger.entries = {};
  ledger.entries[entryKey] = {
    draftId: draft.draftId,
    recipientEmail: draft.recipientEmail,
    companyName: draft.companyName,
    subject: draft.subject,
    messageId,
    status,
    transport,
    timestamp: new Date().toISOString(),
  };
  saveLedger(ledgerPath, ledger);
}

function wrapBase64(buf: Buffer): string {
  const b64 = buf.toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join("\r\n");
}

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function encodeHeaderValue(value: string): string {
  const clean = sanitizeHeader(value);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function buildRawMimeMessage(
  draft: OutreachDraft,
  senderName: string,
  senderEmail: string,
  repoRoot: string = REPO_ROOT,
): { raw: string; messageId: string } {
  const attachmentPath = resolve(repoRoot, draft.attachmentPath);
  if (!existsSync(attachmentPath)) {
    throw new Error(`Attachment missing for ${draft.draftId}: ${attachmentPath}`);
  }

  const domain = senderEmail.split("@").pop() || "gmail.com";
  const messageId = `<${Date.now()}.${randomBytes(8).toString("hex")}@${domain}>`;
  const boundary = `----=_Part_${randomBytes(12).toString("hex")}`;
  const cleanSenderName = encodeHeaderValue(senderName).replaceAll('"', "");
  const cleanRecipient = sanitizeHeader(draft.recipientEmail);
  const cleanSubject = encodeHeaderValue(draft.subject);
  const bodyText = `${draft.body.replace(/\r?\n/g, "\r\n").trimEnd()}\r\n`;
  const pdfBytes = readFileSync(attachmentPath);

  const lines = [
    `From: "${cleanSenderName}" <${sanitizeHeader(senderEmail)}>`,
    `To: ${cleanRecipient}`,
    `Subject: ${cleanSubject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(Buffer.from(bodyText, "utf8")),
    "",
    `--${boundary}`,
    'Content-Type: application/pdf; name="Sahidhullah-H-Resume.pdf"',
    "Content-Transfer-Encoding: base64",
    'Content-Disposition: attachment; filename="Sahidhullah-H-Resume.pdf"',
    "",
    wrapBase64(pdfBytes),
    "",
    `--${boundary}--`,
    "",
  ];

  return { raw: lines.join("\r\n"), messageId };
}

export function dotStuffSmtp(rawMessage: string): string {
  return rawMessage
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

class LineSocket {
  private buffer = "";
  private waiters: Array<(line: string) => void> = [];
  private errWaiters: Array<(err: Error) => void> = [];
  private closedError: Error | null = null;

  constructor(public socket: net.Socket | tls.TLSSocket) {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      this.buffer += chunk;
      this.flushLines();
    });
    socket.on("error", (err) => this.fail(err));
    socket.on("close", () => this.fail(new Error("Connection closed unexpectedly")));
  }

  private fail(err: Error): void {
    if (!this.closedError) this.closedError = err;
    while (this.errWaiters.length > 0) {
      const reject = this.errWaiters.shift();
      this.waiters.shift();
      reject?.(err);
    }
  }

  private flushLines(): void {
    while (this.waiters.length > 0) {
      const idx = this.buffer.indexOf("\n");
      if (idx === -1) break;
      const line = this.buffer.slice(0, idx).replace(/\r$/, "");
      this.buffer = this.buffer.slice(idx + 1);
      const resolveLine = this.waiters.shift();
      this.errWaiters.shift();
      resolveLine?.(line);
    }
  }

  nextLine(): Promise<string> {
    const idx = this.buffer.indexOf("\n");
    if (idx !== -1) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, "");
      this.buffer = this.buffer.slice(idx + 1);
      return Promise.resolve(line);
    }
    if (this.closedError) {
      return Promise.reject(this.closedError);
    }
    return new Promise((res, rej) => {
      this.waiters.push(res);
      this.errWaiters.push(rej);
    });
  }

  async readSmtpResponse(): Promise<{ code: number; text: string }> {
    const lines: string[] = [];
    let code = 0;
    while (true) {
      const line = await this.nextLine();
      lines.push(line);
      if (line.length >= 4 && /^\d{3}/.test(line)) {
        code = Number(line.slice(0, 3));
        if (line[3] === " ") break;
      } else if (/^\d{3}$/.test(line)) {
        code = Number(line);
        break;
      }
    }
    return { code, text: lines.join("\n") };
  }

  sendLine(line: string): void {
    this.socket.write(`${line}\r\n`);
  }

  rebind(newSocket: tls.TLSSocket): void {
    this.socket.removeAllListeners("data");
    this.socket.removeAllListeners("error");
    this.socket.removeAllListeners("close");
    this.socket = newSocket;
    this.buffer = "";
    this.closedError = null;
    newSocket.setEncoding("utf8");
    newSocket.on("data", (chunk: string) => {
      this.buffer += chunk;
      this.flushLines();
    });
    newSocket.on("error", (err) => this.fail(err));
    newSocket.on("close", () => this.fail(new Error("TLS connection closed unexpectedly")));
  }
}

async function expectSmtp(client: LineSocket, expectedCode: number, step: string): Promise<void> {
  const resp = await client.readSmtpResponse();
  if (resp.code !== expectedCode) {
    throw new Error(`SMTP ${step} failed (expected ${expectedCode}, got ${resp.code}): ${resp.text}`);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

export async function connectTcpWithOptionalProxy(
  targetHost: string,
  targetPort: number,
  proxyUrlStr: string | undefined = process.env.HTTPS_PROXY || process.env.HTTP_PROXY,
): Promise<net.Socket> {
  if (!proxyUrlStr) {
    return new Promise<net.Socket>((res, rej) => {
      const s = net.createConnection({ host: targetHost, port: targetPort });
      s.setTimeout(30_000, () => s.destroy(new Error(`TCP connection to ${targetHost}:${targetPort} timed out`)));
      s.once("connect", () => {
        s.setTimeout(0);
        res(s);
      });
      s.once("error", rej);
    });
  }

  const proxyUrl = new URL(proxyUrlStr);
  const proxyHost = proxyUrl.hostname;
  const proxyPort = Number(proxyUrl.port || (proxyUrl.protocol === "https:" ? 443 : 80));

  return new Promise<net.Socket>((res, rej) => {
    const sock = net.createConnection({ host: proxyHost, port: proxyPort });
    sock.setTimeout(30_000, () => sock.destroy(new Error(`Proxy CONNECT to ${targetHost}:${targetPort} timed out`)));
    let headerBuf = "";

    const cleanup = () => {
      sock.off("readable", onReadable);
      sock.off("error", onError);
    };
    const onError = (err: Error) => {
      cleanup();
      rej(err);
    };
    const onReadable = () => {
      while (true) {
        const byte = sock.read(1) as Buffer | null;
        if (!byte) break;
        headerBuf += byte.toString("latin1");
        if (headerBuf.endsWith("\r\n\r\n")) {
          cleanup();
          sock.setTimeout(0);
          const statusLine = headerBuf.slice(0, headerBuf.indexOf("\r\n"));
          if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
            sock.destroy();
            rej(new Error(`Proxy CONNECT ${targetHost}:${targetPort} rejected: ${statusLine}`));
            return;
          }
          res(sock);
          return;
        }
        if (headerBuf.length > 16_384) {
          cleanup();
          sock.destroy();
          rej(new Error("Proxy CONNECT response headers too large"));
          return;
        }
      }
    };

    sock.once("error", onError);
    sock.on("readable", onReadable);
    sock.once("connect", () => {
      const hostHeader = targetHost.includes(":") ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`;
      sock.write(`CONNECT ${hostHeader} HTTP/1.1\r\nHost: ${hostHeader}\r\n\r\n`);
    });
  });
}

async function runSmtpSend(
  drafts: readonly OutreachDraft[],
  gmailUser: string,
  senderName: string,
  appPassword: string,
  ledgerPath: string,
  ledger: SendLedger,
  jitterMin: number,
  jitterMax: number,
): Promise<number> {
  console.log(`[outreach:send] Connecting to smtp.gmail.com:587 (STARTTLS) as ${gmailUser}...`);
  const rawSock = await connectTcpWithOptionalProxy("smtp.gmail.com", 587);

  const client = new LineSocket(rawSock);
  try {
    await expectSmtp(client, 220, "greeting");
    client.sendLine("EHLO localhost");
    await expectSmtp(client, 250, "EHLO");
    client.sendLine("STARTTLS");
    await expectSmtp(client, 220, "STARTTLS");

    const tlsSock = await new Promise<tls.TLSSocket>((res, rej) => {
      const ts = tls.connect(
        { socket: rawSock, servername: "smtp.gmail.com", minVersion: "TLSv1.2" },
        () => res(ts),
      );
      ts.setTimeout(30_000, () => ts.destroy(new Error("TLS handshake timed out")));
      ts.once("error", rej);
    });
    client.rebind(tlsSock);

    client.sendLine("EHLO localhost");
    await expectSmtp(client, 250, "EHLO over TLS");

    const authToken = Buffer.from(`\0${gmailUser}\0${appPassword}`, "utf8").toString("base64");
    client.sendLine(`AUTH PLAIN ${authToken}`);
    await expectSmtp(client, 235, "AUTH PLAIN");

    for (let i = 0; i < drafts.length; i++) {
      const draft = drafts[i]!;
      const { raw, messageId } = buildRawMimeMessage(draft, senderName, gmailUser);
      client.sendLine(`MAIL FROM:<${gmailUser}>`);
      await expectSmtp(client, 250, "MAIL FROM");
      client.sendLine(`RCPT TO:<${draft.recipientEmail.trim()}>`);
      await expectSmtp(client, 250, "RCPT TO");
      client.sendLine("DATA");
      await expectSmtp(client, 354, "DATA");
      client.socket.write(`${dotStuffSmtp(raw)}\r\n.\r\n`);
      await expectSmtp(client, 250, `send ${draft.draftId}`);

      recordLedgerEntry(ledger, ledgerPath, draft, messageId, "sent", "smtp");
      console.log(
        `[outreach:send] (${i + 1}/${drafts.length}) Sent ${draft.draftId} -> ${draft.recipientEmail}`,
      );

      if (i + 1 < drafts.length && jitterMax > 0) {
        const min = Math.max(0, jitterMin);
        const max = Math.max(min, jitterMax);
        const delaySec = min + Math.random() * (max - min);
        console.log(`[outreach:send] Waiting ${delaySec.toFixed(1)}s before next send...`);
        await sleep(delaySec * 1000);
      }
    }

    client.sendLine("QUIT");
    await expectSmtp(client, 221, "QUIT").catch(() => undefined);
    return 0;
  } finally {
    client.socket.destroy();
  }
}

async function readImapUntilTag(client: LineSocket, tag: string): Promise<void> {
  while (true) {
    const line = await client.nextLine();
    if (line.startsWith(`${tag} OK`)) return;
    if (line.startsWith(`${tag} NO`) || line.startsWith(`${tag} BAD`)) {
      throw new Error(`IMAP command ${tag} failed: ${line}`);
    }
  }
}

async function runImapDrafts(
  drafts: readonly OutreachDraft[],
  gmailUser: string,
  senderName: string,
  appPassword: string,
  ledgerPath: string,
  ledger: SendLedger,
): Promise<number> {
  console.log(`[outreach:draft] Connecting to imap.gmail.com:993 as ${gmailUser}...`);
  const rawSock = await connectTcpWithOptionalProxy("imap.gmail.com", 993);
  const tlsSock = await new Promise<tls.TLSSocket>((res, rej) => {
    const ts = tls.connect({ socket: rawSock, servername: "imap.gmail.com", minVersion: "TLSv1.2" }, () =>
      res(ts),
    );
    ts.setTimeout(30_000, () => ts.destroy(new Error("IMAP TLS handshake timed out")));
    ts.once("error", rej);
  });

  const client = new LineSocket(tlsSock);
  try {
    const greeting = await client.nextLine();
    if (!greeting.startsWith("* OK")) {
      throw new Error(`Unexpected IMAP greeting: ${greeting}`);
    }
    const esc = (s: string) => s.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
    client.sendLine(`A001 LOGIN "${esc(gmailUser)}" "${esc(appPassword)}"`);
    await readImapUntilTag(client, "A001");

    for (let i = 0; i < drafts.length; i++) {
      const draft = drafts[i]!;
      const { raw, messageId } = buildRawMimeMessage(draft, senderName, gmailUser);
      const byteLen = Buffer.byteLength(raw, "utf8");
      const tag = `A${String(i + 2).padStart(3, "0")}`;
      client.sendLine(`${tag} APPEND "[Gmail]/Drafts" (\\Draft) {${byteLen}}`);
      while (true) {
        const line = await client.nextLine();
        if (line.startsWith("+")) break;
        if (line.startsWith(`${tag} NO`) || line.startsWith(`${tag} BAD`)) {
          throw new Error(`IMAP APPEND rejected: ${line}`);
        }
      }
      client.socket.write(`${raw}\r\n`);
      await readImapUntilTag(client, tag);
      recordLedgerEntry(ledger, ledgerPath, draft, messageId, "drafted", "imap");
      console.log(
        `[outreach:draft] (${i + 1}/${drafts.length}) Saved draft for ${draft.draftId} -> ${draft.recipientEmail}`,
      );
    }

    client.sendLine("AZZZ LOGOUT");
    await readImapUntilTag(client, "AZZZ").catch(() => undefined);
    return 0;
  } finally {
    client.socket.destroy();
  }
}

function runDryRun(
  drafts: readonly OutreachDraft[],
  gmailUser: string,
  senderName: string,
  appPassword: string,
  envPath: string,
): number {
  const errors: string[] = [];
  if (!existsSync(envPath)) {
    errors.push(`Missing env file: ${envPath}`);
  }
  if (!EMAIL_RE.test(gmailUser)) {
    errors.push(`Invalid GMAIL_USER in .env.outreach: '${gmailUser}'`);
  }

  for (const draft of drafts) {
    const recipient = String(draft.recipientEmail ?? "").trim();
    if (!EMAIL_RE.test(recipient)) {
      errors.push(`${draft.draftId}: invalid recipientEmail '${recipient}'`);
    }
    const att = resolve(REPO_ROOT, String(draft.attachmentPath ?? ""));
    if (!existsSync(att) || statSync(att).size < 2000) {
      errors.push(`${draft.draftId}: missing/invalid PDF '${draft.attachmentPath}'`);
    }
  }

  const cleanedPw = appPassword.replace(/\s+/g, "");
  const pwStatus =
    !cleanedPw || appPassword.trim() === PLACEHOLDER_PASSWORD
      ? "PLACEHOLDER (turn on 2-Step Verification -> App passwords)"
      : `CONFIGURED (${cleanedPw.length} chars)`;

  console.log(`[outreach:dry-run] Env file: ${envPath} (exists=${existsSync(envPath)})`);
  console.log(`[outreach:dry-run] Sender: ${senderName} <${gmailUser}>`);
  console.log(`[outreach:dry-run] App Password status: ${pwStatus}`);
  console.log(`[outreach:dry-run] Targets ready to process: ${drafts.length}`);

  if (drafts.length > 0) {
    const first = drafts[0]!;
    console.log(
      `[outreach:dry-run] Sample target: ${first.draftId} -> ${first.recipientEmail} | ${first.companyName} | ${first.attachmentPath}`,
    );
  }

  if (errors.length > 0) {
    console.error(`[outreach:dry-run] FAILED validation (${errors.length} error(s)):`);
    for (const err of errors) console.error(`  - ${err}`);
    return 1;
  }

  console.log("[outreach:dry-run] Validation PASSED.");
  return 0;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  let mode: CliOptions["mode"] = "dry-run";
  let inputPath = DEFAULT_INPUT_PATH;
  let envPath = DEFAULT_ENV_PATH;
  let ledgerPath = DEFAULT_LEDGER_PATH;
  let limit: number | null = null;
  let group: number | null = null;
  const idsFilter = new Set<string>();
  let jitterMin = 25;
  let jitterMax = 65;

  const rest = [...argv];
  let token: string | undefined;
  while ((token = rest.shift()) !== undefined) {
    if (token === "--dry-run") mode = "dry-run";
    else if (token === "--draft") mode = "draft";
    else if (token === "--send") mode = "send";
    else if (token === "--input") inputPath = resolve(rest.shift() ?? "");
    else if (token === "--env") envPath = resolve(rest.shift() ?? "");
    else if (token === "--ledger") ledgerPath = resolve(rest.shift() ?? "");
    else if (token === "--limit") limit = Number(rest.shift());
    else if (token === "--group") group = Number(rest.shift());
    else if (token === "--jitter-min") jitterMin = Number(rest.shift());
    else if (token === "--jitter-max") jitterMax = Number(rest.shift());
    else if (token === "--id") {
      for (const part of (rest.shift() ?? "").split(",")) {
        const trimmed = part.trim();
        if (trimmed) idsFilter.add(trimmed);
      }
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  return { mode, inputPath, envPath, ledgerPath, limit, group, idsFilter, jitterMin, jitterMax };
}

async function main(): Promise<number> {
  const opts = parseCliArgs(process.argv.slice(2));
  const envValues = loadEnvFile(opts.envPath);

  if (!existsSync(opts.inputPath)) {
    console.error(`[outreach] Missing compiled drafts JSON: ${opts.inputPath}`);
    return 1;
  }

  const payload = JSON.parse(readFileSync(opts.inputPath, "utf8")) as { drafts?: OutreachDraft[] };
  const allDrafts = payload.drafts ?? [];
  const gmailUser = envValues.GMAIL_USER ?? "";
  const senderName = envValues.SENDER_NAME ?? "Sahidhullah H";
  const rawPassword = envValues.GMAIL_APP_PASSWORD ?? "";

  const ledger = loadLedger(opts.ledgerPath);
  const selected = filterDrafts(allDrafts, ledger, opts.group, opts.idsFilter, opts.limit);

  if (opts.mode === "dry-run") {
    return runDryRun(selected, gmailUser, senderName, rawPassword, opts.envPath);
  }

  const cleanedPw = rawPassword.replace(/\s+/g, "").trim();
  if (!cleanedPw || rawPassword.trim() === PLACEHOLDER_PASSWORD) {
    console.error("[outreach] GMAIL_APP_PASSWORD is missing or placeholder in .env.outreach.");
    return 2;
  }
  if (!EMAIL_RE.test(gmailUser)) {
    console.error(`[outreach] Invalid GMAIL_USER in .env.outreach: '${gmailUser}'`);
    return 2;
  }

  if (opts.mode === "draft") {
    return runImapDrafts(selected, gmailUser, senderName, cleanedPw, opts.ledgerPath, ledger);
  }

  return runSmtpSend(
    selected,
    gmailUser,
    senderName,
    cleanedPw,
    opts.ledgerPath,
    ledger,
    opts.jitterMin,
    opts.jitterMax,
  );
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isEntrypoint) {
  main()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error("[outreach] error:", err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
