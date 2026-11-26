import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
const saltLength = 16;
const keyLength = 64;
const hashPattern = /^scrypt-v1\$([a-f0-9]{32})\$([a-f0-9]{128})$/u;

function derivePasswordKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      keyLength,
      { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      },
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(saltLength);
  const key = await derivePasswordKey(password, salt);

  return `scrypt-v1$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  hash: string,
): Promise<boolean> {
  const [, salt, expectedKey] = hashPattern.exec(hash) ?? [];
  if (!salt || !expectedKey) return false;

  const key = await derivePasswordKey(password, Buffer.from(salt, "hex"));
  return timingSafeEqual(key, Buffer.from(expectedKey, "hex"));
}
