// Serves the app and bridges each plotter board to the browser.
// The page may be open on another computer, so this process owns the USB ports.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT ?? 8080);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");
const BY_ID = "/dev/serial/by-id";
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

// Framed Halt (0x13) and SetCurrent 0 (0x21). The page speaks the protocol;
// this process only stops the machine after the last browser disconnects.
const HALT = Buffer.from([0x04, 0x13, 0xa2, 0xc3, 0x00]);
const COILS_OFF = Buffer.from([0x02, 0x21, 0x01, 0x03, 0x6a, 0x7d, 0x00]);

function discover() {
  let names = [];
  try {
    names = fs.readdirSync(BY_ID);
  } catch {
    return [];
  }
  const ports = [];
  for (const name of names) {
    const match = name.match(/_(motor_a|motor_b|pen)-if\d+$/);
    if (match) ports.push({ id: match[1], path: path.join(BY_ID, name) });
  }
  return ports.sort((a, b) => a.id.localeCompare(b.id));
}

const links = new Map();

function enqueue(link, data) {
  link.chain = link.chain.then(() => link.fh.write(data)).catch(() => {});
}

async function linkFor(id) {
  const existing = links.get(id);
  if (existing) return existing;
  const found = discover().find((port) => port.id === id);
  if (!found) return null;
  try {
    execFileSync("stty", ["-F", found.path, "raw", "-echo", "-hupcl", "115200"], { stdio: "ignore" });
  } catch {
    // USB CDC does not use the baud rate. HUPCL off avoids a reset when the port opens.
  }
  const fh = await fs.promises.open(found.path, "r+");
  const link = { id, fh, client: null, chain: Promise.resolve(), idle: null };
  links.set(id, link);
  void readLoop(link);
  return link;
}

async function readLoop(link) {
  const buf = Buffer.alloc(8192);
  try {
    for (;;) {
      const { bytesRead } = await link.fh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        continue;
      }
      const client = link.client;
      if (client && client.readyState === 1) client.send(Buffer.from(buf.subarray(0, bytesRead)));
    }
  } catch {
    links.delete(link.id);
    clearTimeout(link.idle);
    try {
      link.client?.close();
    } catch {
      // already gone
    }
    await link.fh.close().catch(() => {});
  }
}

function release(link, socket) {
  if (link.client !== socket) return;
  link.client = null;
  clearTimeout(link.idle);
  // A refresh opens a new socket immediately. Wait before turning the coils off.
  link.idle = setTimeout(() => {
    if (link.client) return;
    enqueue(link, HALT);
    if (link.id !== "pen") enqueue(link, COILS_OFF);
  }, 1500);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/api/host") {
    const body = JSON.stringify({ ports: discover().map((port) => port.id) });
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(body);
    return;
  }
  const rel = decodeURIComponent(url.pathname);
  const file = path.resolve(DIST, rel === "/" ? "index.html" : "." + rel);
  if (file !== DIST && !file.startsWith(DIST + path.sep)) {
    res.writeHead(403);
    res.end();
    return;
  }
  fs.readFile(file, (error, data) => {
    if (error) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    res.end(data);
  });
});

const sockets = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const match = url.pathname.match(/^\/serial\/(motor_a|motor_b|pen)$/);
  if (!match) {
    socket.destroy();
    return;
  }
  const id = match[1];
  sockets.handleUpgrade(req, socket, head, (ws) => {
    // The browser can send as soon as the socket opens, before the tty is open.
    const early = [];
    let link = null;
    const bytesOf = (data) => (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data));
    ws.on("message", (data) => {
      const bytes = bytesOf(data);
      if (!link) early.push(bytes);
      else if (link.client === ws) enqueue(link, bytes);
    });
    ws.on("close", () => {
      if (link) release(link, ws);
    });
    linkFor(id)
      .then((opened) => {
        if (!opened || ws.readyState !== 1) {
          ws.close(1011, "board not plugged in");
          return;
        }
        const previous = opened.client;
        clearTimeout(opened.idle);
        opened.client = ws;
        link = opened;
        previous?.close();
        for (const bytes of early) enqueue(opened, bytes);
      })
      .catch(() => ws.close(1011, "could not open the port"));
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`rusty-plotter on port ${PORT}, boards: ${discover().map((port) => port.id).join(", ") || "none"}`);
});
