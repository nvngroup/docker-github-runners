import { afterEach, describe, expect, test } from "bun:test";
import {
  decryptSecret,
  DUMMY_HASH,
  encryptSecret,
  hashPassword,
  randomToken,
  sha256,
  verifyPassword,
} from "@/lib/crypto";

describe("senhas (scrypt)", () => {
  test("hash no formato scrypt$salt$hash e verificação", async () => {
    const h = await hashPassword("minha-senha-forte");
    expect(h).toMatch(/^scrypt\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword("minha-senha-forte", h)).toBe(true);
    expect(await verifyPassword("senha-errada", h)).toBe(false);
  });

  test("salt aleatório: mesma senha, hashes diferentes", async () => {
    expect(await hashPassword("x")).not.toBe(await hashPassword("x"));
  });

  test("hash em formato desconhecido nunca valida", async () => {
    expect(await verifyPassword("x", "bcrypt$a$b")).toBe(false);
    expect(await verifyPassword("x", "")).toBe(false);
    expect(await verifyPassword("x", "scrypt$$")).toBe(false);
  });

  test("DUMMY_HASH (usuário inexistente) nunca valida", async () => {
    expect(await verifyPassword("", DUMMY_HASH)).toBe(false);
    expect(await verifyPassword("qualquer", DUMMY_HASH)).toBe(false);
  });
});

describe("tokens", () => {
  test("randomToken é base64url e único", () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
    expect(randomToken(8)).toHaveLength(11);
  });

  test("sha256 em hex", () => {
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("segredos (AES-256-GCM)", () => {
  const original = process.env.SECRETS_KEY;
  afterEach(() => {
    process.env.SECRETS_KEY = original;
  });

  test("cifra e decifra; o texto cifrado não contém o segredo", () => {
    const enc = encryptSecret("ghp_supersecreto");
    expect(enc).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);
    expect(enc).not.toContain("ghp_supersecreto");
    expect(decryptSecret(enc)).toBe("ghp_supersecreto");
  });

  test("IV aleatório: mesmo segredo, cifras diferentes", () => {
    expect(encryptSecret("a")).not.toBe(encryptSecret("a"));
  });

  test("detecta adulteração (tag GCM)", () => {
    const [v, iv, tag, ct] = encryptSecret("segredo").split(":");
    const flipped = Buffer.from(ct, "base64");
    flipped[0] ^= 0xff;
    expect(() => decryptSecret([v, iv, tag, flipped.toString("base64")].join(":"))).toThrow();
  });

  test("rejeita formato desconhecido", () => {
    expect(() => decryptSecret("v2:a:b:c")).toThrow("segredo em formato desconhecido");
    expect(() => decryptSecret("lixo")).toThrow("segredo em formato desconhecido");
  });

  test("aceita SECRETS_KEY em base64 e exige 32 bytes", () => {
    process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString("base64");
    expect(decryptSecret(encryptSecret("ok"))).toBe("ok");
    process.env.SECRETS_KEY = "curta";
    expect(() => encryptSecret("x")).toThrow("SECRETS_KEY inválida");
  });

  test("chave diferente não decifra", () => {
    const enc = encryptSecret("x");
    process.env.SECRETS_KEY = "f".repeat(64);
    expect(() => decryptSecret(enc)).toThrow();
  });
});
