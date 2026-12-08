export const VAULT_VERSION = 1;
export const PBKDF2_ITERATIONS = 600_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function deriveKey(password, salt, iterations = PBKDF2_ITERATIONS) {
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptVault(vault, password, options = {}) {
  if (!password) throw new Error("A master password is required");
  const salt = options.salt || crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iterations = options.iterations || PBKDF2_ITERATIONS;
  const key = await deriveKey(password, salt, iterations);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(JSON.stringify(vault)));
  return {
    format: "ssh-manager-vault",
    version: VAULT_VERSION,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: bytesToBase64(salt) },
    cipher: { name: "AES-256-GCM", iv: bytesToBase64(iv) },
    ciphertext: bytesToBase64(new Uint8Array(ciphertext))
  };
}

export async function decryptVault(envelope, password) {
  if (!envelope || envelope.format !== "ssh-manager-vault" || envelope.version !== VAULT_VERSION) {
    throw new Error("Unsupported or invalid SSH Manager vault");
  }
  try {
    const salt = base64ToBytes(envelope.kdf.salt);
    const iv = base64ToBytes(envelope.cipher.iv);
    const key = await deriveKey(password, salt, envelope.kdf.iterations);
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, base64ToBytes(envelope.ciphertext));
    return JSON.parse(decoder.decode(plaintext));
  } catch {
    throw new Error("Incorrect master password or damaged vault");
  }
}

export function validateEnvelope(envelope) {
  return Boolean(
    envelope && envelope.format === "ssh-manager-vault" && envelope.version === VAULT_VERSION &&
    envelope.kdf?.name === "PBKDF2" && envelope.kdf?.hash === "SHA-256" &&
    Number.isInteger(envelope.kdf?.iterations) && envelope.kdf.iterations >= 100_000 &&
    envelope.cipher?.name === "AES-256-GCM" && envelope.cipher?.iv && envelope.ciphertext
  );
}
