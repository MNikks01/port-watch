// A webhook receiver for the demo and the smoke test: POST /hook stores the delivery, GET /hook says how many arrived.
import { createServer } from "node:http";

const received = [];
createServer((req, res) => {
  if (req.url === "/healthz") return void res.end("ok");
  if (req.url !== "/hook") return void res.writeHead(404).end();
  if (req.method === "GET")
    return void res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ received: received.length, last: received.at(-1) ?? null }));
  let body = "";
  req.on("data", (c) => (body += c.length + body.length < 100_000 ? c : ""));
  req.on("end", () => {
    received.push({ delivery: req.headers["x-port-watch-delivery"], body: JSON.parse(body || "null") });
    res.writeHead(204).end();
  });
}).listen(Number(process.argv[2] ?? 8080));
