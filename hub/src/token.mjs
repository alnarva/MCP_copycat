import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function ensureAuthToken(tokenFilePath) {
  if (fs.existsSync(tokenFilePath)) {
    const existing = fs.readFileSync(tokenFilePath, "utf8").trim();
    if (existing.length >= 32) {
      fs.chmodSync(tokenFilePath, 0o600);
      return existing;
    }
  }

  fs.mkdirSync(path.dirname(tokenFilePath), { recursive: true });
  const token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(tokenFilePath, `${token}\n`, { mode: 0o600 });
  fs.chmodSync(tokenFilePath, 0o600);
  return token;
}

export function verifyTokenConstantTime(expected, candidate) {
  const a = Buffer.from(String(expected), "utf8");
  const b = Buffer.from(String(candidate), "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}
