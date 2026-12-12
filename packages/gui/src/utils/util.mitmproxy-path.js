import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function resolveMitmproxyPath() {
  const candidates = [
    path.join(__dirname, "bridge", "mitmproxy.js"),
    path.join(__dirname, "mitmproxy.js"),
  ];
  return candidates.find((file) => fs.existsSync(file)) || candidates[0];
}

export default resolveMitmproxyPath;
