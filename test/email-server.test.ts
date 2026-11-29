// The email server entered in Settings (host, port, security, user name, password, sender): saved,
// its password never shown, and used by the real mail client, checked against a stand-in SMTP server.
import { afterAll, describe, expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { fresh, store } from "./helpers";
import { nodemailerMailer } from "../src/services/mail-nodemailer";
import { useMailer } from "../src/services/mailer";
import { mailSetup, realMail } from "../src/services/real";

type Seen = { auth?: string; from?: string; to?: string; data?: string };
const seen: Seen[] = [];
let rejectAuth = false;

/** A small SMTP server: greets, accepts AUTH PLAIN, one message, and remembers what it was given. */
const server = createServer((sock: Socket) => {
  const s: Seen = {};
  let inData = false;
  let buf = "";
  sock.write("220 standin ESMTP\r\n");
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    for (;;) {
      if (inData) {
        const end = buf.indexOf("\r\n.\r\n");
        if (end < 0) return;
        s.data = buf.slice(0, end);
        buf = buf.slice(end + 5);
        inData = false;
        seen.push(s);
        sock.write("250 queued\r\n");
        continue;
      }
      const nl = buf.indexOf("\r\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 2);
      if (/^EHLO/i.test(line)) sock.write("250-standin\r\n250 AUTH PLAIN\r\n");
      else if (/^AUTH PLAIN /i.test(line)) {
        s.auth = Buffer.from(line.slice(11), "base64").toString("utf8").split("\0").slice(1).join(":");
        sock.write(rejectAuth ? "535 5.7.8 Username and Password not accepted\r\n" : "235 ok\r\n");
      } else if (/^MAIL FROM:/i.test(line)) (s.from = line.slice(10)), sock.write("250 ok\r\n");
      else if (/^RCPT TO:/i.test(line)) (s.to = line.slice(8)), sock.write("250 ok\r\n");
      else if (/^DATA/i.test(line)) (inData = true), sock.write("354 go\r\n");
      else if (/^QUIT/i.test(line)) sock.end("221 bye\r\n");
      else sock.write("250 ok\r\n");
    }
  });
  sock.on("error", () => {});
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as { port: number }).port;
afterAll(() => void server.close());
useMailer(nodemailerMailer);

const PASSWORD = 'p@ss word "with" spaces:1';

describe("the email server in Settings", () => {
  test("Settings has the fields; the password is saved as typed and no part of it is ever shown", async () => {
    const { call } = await fresh({ alertEmail: "owner@example.com" });
    const page = (await call("GET", "/settings")).text;
    for (const name of ["smtpHost", "smtpPort", "smtpSecurity", "smtpUser", "smtpPassword", "mailFrom"]) expect(page).toContain(`name="${name}"`);
    expect(page).toContain("Email server");
    expect(await mailSetup()).toBeUndefined();

    const saved = await call("PUT", "/api/settings", { smtpHost: "127.0.0.1", smtpPort: port, smtpSecurity: "none", smtpUser: "sender@example.com", secrets: { smtpPassword: PASSWORD } });
    expect(saved.status).toBe(200);
    expect(saved.json.settings).toMatchObject({ smtpHost: "127.0.0.1", smtpPort: port, smtpSecurity: "none", smtpUser: "sender@example.com" });
    expect(saved.json.secrets.smtpPassword).toBe(true);
    expect(saved.json.secretEndings.smtpPassword).toBe("");
    expect(await store.secret("smtpPassword")).toBe(PASSWORD);
    const after = (await call("GET", "/settings")).text;
    expect(after).toContain('value="127.0.0.1"');
    expect(after).toContain('data-testid="saved-smtpPassword"');
    expect(after).not.toContain("spaces:1");
    expect(JSON.stringify(saved.json)).not.toContain("spaces");

    // A blank password keeps the saved one; a server written as an address is refused in plain words.
    await call("PUT", "/api/settings", { secrets: { smtpPassword: "" } });
    expect(await store.secret("smtpPassword")).toBe(PASSWORD);
    const bad = await call("PUT", "/api/settings", { smtpHost: "smtp://mail.example.com:587" });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toContain("without smtp://");
    expect((await call("PUT", "/api/settings", { smtpPort: 70000 })).status).toBe(400);
  });

  test("a test email goes through the saved server with the saved sign-in, from the user name unless a sender is set", async () => {
    await fresh({ alertEmail: "owner@example.com", smtpHost: "127.0.0.1", smtpPort: port, smtpSecurity: "none", smtpUser: "sender@example.com" });
    await store.saveSecrets({ smtpPassword: PASSWORD });
    seen.length = 0;
    const message = await realMail.test("owner@example.com");
    expect(message).toBe(`A test email was sent to owner@example.com through 127.0.0.1, port ${port}, from Daily AI News <sender@example.com>.`);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.auth).toBe(`sender@example.com:${PASSWORD}`);
    expect(seen[0]!.from).toContain("<sender@example.com>");
    expect(seen[0]!.to).toContain("<owner@example.com>");
    expect(seen[0]!.data).toContain("Subject: Daily AI News: test email");

    await store.saveSettings({ ...(await store.settings()), mailFrom: "News Desk <desk@example.com>" });
    await realMail.send("owner@example.com", "An alert", "Something needs you.");
    expect(seen[1]!.from).toContain("<desk@example.com>");
    expect(seen[1]!.data).toContain("From: News Desk <desk@example.com>");
    expect(seen[1]!.data).toContain("Something needs you.");
  });

  test("problems are said plainly, without the password: a refused sign-in, a server that is not there, nothing set up", async () => {
    await fresh({ alertEmail: "owner@example.com", smtpHost: "127.0.0.1", smtpPort: port, smtpSecurity: "none", smtpUser: "sender@example.com" });
    await store.saveSecrets({ smtpPassword: PASSWORD });
    rejectAuth = true;
    try {
      const refused = await realMail.test("owner@example.com").catch((e) => (e as Error).message);
      expect(refused).toContain("The email server refused the user name or password");
      expect(refused).not.toContain("spaces:1");
    } finally {
      rejectAuth = false;
    }
    // Nothing listens on port 1.
    await store.saveSettings({ ...(await store.settings()), smtpPort: 1 });
    const unreachable = await realMail.test("owner@example.com").catch((e) => (e as Error).message);
    expect(unreachable).toContain("The email server could not be reached; check its name, port and security setting");
    // No server entered (and no SMTP_URL): the test says where to set it; alerts are simply not sent.
    await store.saveSettings({ ...(await store.settings()), smtpHost: "" });
    expect(await realMail.test("owner@example.com").catch((e) => (e as Error).message)).toContain("Fill in the email server in Settings");
    await realMail.send("owner@example.com", "x", "y");
    expect((await realMail.test("").catch((e) => (e as Error).message))).toContain("Email sending is not set up");
  }, 60_000);

  test("without an email server in Settings, the SMTP_URL the server was started with is still used", async () => {
    await fresh({ alertEmail: "owner@example.com" });
    process.env.SMTP_URL = `smtp://envuser:envpass@127.0.0.1:${port}?ignoreTLS=true`;
    process.env.MAIL_FROM = "Env Sender <env@example.com>";
    try {
      seen.length = 0;
      const setup = await mailSetup();
      expect(setup?.via).toBe("the SMTP_URL the server was started with");
      await realMail.send("owner@example.com", "From the environment", "Still works.");
      expect(seen[0]!.auth).toBe("envuser:envpass");
      expect(seen[0]!.from).toContain("<env@example.com>");
    } finally {
      delete process.env.SMTP_URL;
      delete process.env.MAIL_FROM;
    }
  });
});
