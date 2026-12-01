import http from "node:http";

// Docker Desktop does not publish ports on an internal network. This gateway
// exposes only the app; app/database/sink containers retain no external route.
http
  .createServer((request, response) => {
    const upstream = http.request(
      {
        hostname: "app",
        port: 3000,
        method: request.method,
        path: request.url,
        headers: { ...request.headers, "x-forwarded-proto": "http" },
      },
      (result) => {
        response.writeHead(result.statusCode ?? 502, result.headers);
        result.pipe(response);
      },
    );
    upstream.on("error", () => {
      response.writeHead(502);
      response.end("Demo app unavailable");
    });
    request.pipe(upstream);
  })
  .listen(3000, "0.0.0.0");
