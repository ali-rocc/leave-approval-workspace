import http from "node:http";

// Acknowledge wake-up events without claiming jobs or delivering email.
http
  .createServer((request, response) => {
    request.resume();
    response.writeHead(202, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ captured: true, emailDelivery: false }));
  })
  .listen(8080, "0.0.0.0");
