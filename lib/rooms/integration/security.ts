import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "crypto";
import { lookup } from "dns/promises";
import http from "http";
import https from "https";
import { isIP } from "net";

export class IntegrationError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export const missing = () =>
  new IntegrationError(404, "not_found", "Resource not found.");
export const digest = (value: string) =>
  createHash("sha256").update(value).digest();
export const credentialDigest = (secret: string) =>
  digest("data-room:credential:v1\0" + secret);
export function equal(a: Uint8Array, b: Uint8Array) {
  return (
    a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}
function master(purpose: string) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret || secret.length < 16)
    throw new Error("Integration master key is unavailable");
  return Buffer.from(hkdfSync("sha256", secret, "data-room:p5", purpose, 32));
}
export function sealSecret(partition: string, version: number, secret: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", master("webhook-encryption:v1"), iv);
  cipher.setAAD(Buffer.from(partition + "/" + version));
  const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    data.toString("base64url"),
  ].join(".");
}
export function openSecret(partition: string, version: number, value: string) {
  const [format, iv, tag, data, extra] = value.split(".");
  if (format !== "v1" || !iv || !tag || !data || extra)
    throw new Error("Invalid sealed webhook key");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    master("webhook-encryption:v1"),
    Buffer.from(iv, "base64url"),
  );
  cipher.setAAD(Buffer.from(partition + "/" + version));
  cipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    cipher.update(Buffer.from(data, "base64url")),
    cipher.final(),
  ]).toString("utf8");
}
export function encodeCursor(
  partition: string,
  value: { id: string; createdAt: string },
) {
  const body = Buffer.from(JSON.stringify({ partition, ...value })).toString(
    "base64url",
  );
  return (
    body +
    "." +
    createHmac("sha256", master("cursor:v1")).update(body).digest("base64url")
  );
}
export function decodeCursor(partition: string, value: string) {
  try {
    const [body, signature, extra] = value.split(".");
    if (
      !body ||
      !signature ||
      extra ||
      !equal(
        Buffer.from(signature, "base64url"),
        createHmac("sha256", master("cursor:v1")).update(body).digest(),
      )
    )
      throw Error();
    const data = JSON.parse(Buffer.from(body, "base64url").toString());
    if (
      data.partition !== partition ||
      typeof data.id !== "string" ||
      !Number.isFinite(Date.parse(data.createdAt))
    )
      throw Error();
    return { id: data.id as string, createdAt: new Date(data.createdAt) };
  } catch {
    throw new IntegrationError(400, "invalid_cursor", "Invalid cursor.");
  }
}
export const signWebhook = (secret: string, timestamp: string, body: string) =>
  "v1=" +
  createHmac("sha256", secret)
    .update(timestamp + "." + body)
    .digest("hex");
export function validateEndpoint(
  value: string,
  allowLocalTestEndpoint = false,
) {
  const u = new URL(value);
  const local =
    allowLocalTestEndpoint &&
    ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (
    u.username ||
    u.password ||
    u.hash ||
    (u.protocol !== "https:" && !(local && u.protocol === "http:"))
  )
    throw Error("Invalid webhook endpoint");
  return { u, local };
}
function publicIp(address: string) {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  return (
    isIP(address) === 6 &&
    /^[23]/.test(address) &&
    !/^(2001:(db8|0):|2002:)/i.test(address)
  );
}
// Connect to a validated address, retaining the original TLS name/Host. No DNS re-resolution or redirects.
export async function postWebhook(
  endpoint: string,
  body: string,
  headers: Record<string, string>,
  allowLocalTestEndpoint = false,
): Promise<number> {
  const { u, local } = validateEndpoint(endpoint, allowLocalTestEndpoint),
    hostname = u.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(hostname, { all: true });
  if (
    !addresses.length ||
    addresses.some((a) =>
      local ? !["127.0.0.1", "::1"].includes(a.address) : !publicIp(a.address),
    )
  )
    throw Error("destination_refused");
  const address = addresses[0];
  return new Promise((resolve, reject) => {
    const request = (u.protocol === "https:" ? https : http).request(
      {
        hostname: address.address,
        family: address.family,
        servername: hostname,
        port: u.port || (u.protocol === "https:" ? 443 : 80),
        path: u.pathname + u.search,
        method: "POST",
        agent: false,
        headers: {
          ...headers,
          Host: u.host,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        timeout: 10000,
      },
      (response) => {
        let bytes = 0;
        response.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > 65536) {
            response.destroy();
            reject(Error("response_too_large"));
          }
        });
        response.on("end", () => resolve(response.statusCode ?? 0));
        response.on("error", reject);
      },
    );
    request.on("timeout", () => request.destroy(Error("timeout")));
    request.on("error", reject);
    request.end(body);
  });
}
