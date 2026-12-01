import { createServer, request } from "node:http";

// Expose only Mailpit's web UI/API through a loopback host port. Mailpit itself
// stays on the internal network without an external route or SMTP forwarding.
const options = (req) => ({
  hostname: "mailpit",
  port: 8025,
  method: req.method,
  path: req.url,
  headers: req.headers,
});
const server = createServer((req, res) => {
  const upstream = request(options(req), (reply) => {
    res.writeHead(reply.statusCode ?? 502, reply.headers);
    reply.pipe(res);
  });
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end("Test inbox is starting. Refresh shortly.");
  });
  req.on("aborted", () => upstream.destroy());
  req.pipe(upstream);
});
server.on("upgrade", (req, socket, head) => {
  const upstream = request(options(req));
  upstream.on("upgrade", (reply, peer, upstreamHead) => {
    const headers = [];
    for (let i = 0; i < reply.rawHeaders.length; i += 2)
      headers.push(`${reply.rawHeaders[i]}: ${reply.rawHeaders[i + 1]}`);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\n${headers.join("\r\n")}\r\n\r\n`,
    );
    if (head.length) peer.write(head);
    if (upstreamHead.length) socket.write(upstreamHead);
    socket.on("error", () => peer.destroy());
    peer.on("error", () => socket.destroy());
    peer.pipe(socket).pipe(peer);
  });
  upstream.on("response", () => socket.destroy());
  upstream.on("error", () => socket.destroy());
  upstream.end();
});
server.listen(8025, "0.0.0.0");
