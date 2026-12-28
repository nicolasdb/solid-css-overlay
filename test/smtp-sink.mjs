// A catch-all SMTP server for the invite journey of smoke.mjs: accepts any
// sender, any recipient and any login, keeps what it was sent, and lists it
// as JSON on a second port. Nothing leaves this machine, and no real address
// is ever used. Not a mail server: no TLS, no checks.
//
//   node test/smtp-sink.mjs [smtpPort=2587] [httpPort=2599]
//   curl http://127.0.0.1:2599/mails   -> [{ from, to, raw }]  (quoted-printable decoded)
//   DELETE /mails empties it.
import net from "node:net";
import http from "node:http";

const [smtpPort, httpPort] = [Number(process.argv[2] || 2587), Number(process.argv[3] || 2599)];
const mails = [];

const decodeQp = (text) => text.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

net.createServer((socket) => {
  let mail = null;
  let buffer = "";
  let authSteps = 0;
  const say = (line) => socket.write(`${line}\r\n`);
  say("220 sink ESMTP");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("latin1");
    for (;;) {
      if (mail?.data) {
        const end = buffer.indexOf("\r\n.\r\n");
        if (end < 0) return;
        mail.raw = decodeQp(buffer.slice(0, end));
        buffer = buffer.slice(end + 5);
        mails.push({ from: mail.from, to: mail.to, raw: mail.raw });
        mail = null;
        say("250 queued");
        continue;
      }
      const eol = buffer.indexOf("\r\n");
      if (eol < 0) return;
      const line = buffer.slice(0, eol);
      buffer = buffer.slice(eol + 2);
      const verb = line.slice(0, 4).toUpperCase();
      if (authSteps > 0) { authSteps -= 1; authSteps ? say("334 UGFzc3dvcmQ6") : say("235 ok"); continue; }
      if (verb === "EHLO" || verb === "HELO") { socket.write("250-sink\r\n250 AUTH PLAIN LOGIN\r\n"); }
      else if (verb === "AUTH") { if (line.split(" ").length > 2) say("235 ok"); else { authSteps = 2; say("334 VXNlcm5hbWU6"); } }
      else if (verb === "MAIL") { mail = { from: line.slice(10).replace(/[<>]/g, ""), to: [] }; say("250 ok"); }
      else if (verb === "RCPT") { mail?.to.push(line.slice(8).replace(/[<>]/g, "")); say("250 ok"); }
      else if (verb === "DATA") { mail.data = true; say("354 go"); }
      else if (verb === "QUIT") { say("221 bye"); socket.end(); return; }
      else say("250 ok");
    }
  });
  socket.on("error", () => {});
}).listen(smtpPort, "0.0.0.0");

http.createServer((req, res) => {
  if (req.method === "DELETE") mails.length = 0;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(mails));
}).listen(httpPort, "127.0.0.1", () => console.log(`smtp-sink: smtp ${smtpPort}, http 127.0.0.1:${httpPort}`));
