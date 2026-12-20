import { createDecipheriv } from "node:crypto";
import { gunzipSync } from "node:zlib";
import {
  BrokerError,
  canonical,
  id,
  object,
  parseJson,
  requireValue,
  unb64,
} from "../../format.js";

// Broker's GNU tar profile contains only flat regular files. Never interpret links,
// prefix paths, extended records or archive-supplied ownership/permissions.
export function readLinuxArchive(bytes: Buffer) {
  const tar = gunzipSync(bytes, { maxOutputLength: 256 * 1024 * 1024 });
  const files: Record<string, Buffer> = Object.create(null);
  const unsafe = "unsafe-component-path";
  let offset = 0;
  let count = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(b => b === 0)) break;
    const field = (from: number, to: number) =>
      header.toString("latin1", from, to).replace(/\0+ *$/, "");
    const name = field(0, 100);
    const size = field(124, 136);
    const checksum = header.reduce(
      (sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b),
      0,
    );
    requireValue(
      /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name) &&
        !Object.hasOwn(files, name) &&
        ++count <= 2000 &&
        header[156] === 48 &&
        header.subarray(345, 500).every(b => b === 0) &&
        /^[0-7]+$/.test(size) &&
        checksum === Number.parseInt(field(148, 156), 8),
      unsafe,
    );
    const length = Number.parseInt(size, 8);
    offset += 512;
    requireValue(offset + length <= tar.length, unsafe);
    files[name] = tar.subarray(offset, offset + length);
    offset += Math.ceil(length / 512) * 512;
  }
  requireValue(
    tar.length % 512 === 0 &&
      offset + 1024 <= tar.length &&
      tar.subarray(offset).every(b => b === 0),
    unsafe,
  );
  return files;
}

// Interoperate with Broker 0.3.2 SecretServiceProtector. Only the item ID
// goes on the command line. The wrapping key never leaves this operation.
export async function openLinuxGrant(
  ciphertext: Buffer,
  vaultId: string,
  lookup: (args: string[]) => Promise<Buffer>,
) {
  const envelope = object(parseJson(ciphertext), ["format", "keyId", "box"]);
  requireValue(
    envelope.format === "astra-credential-broker.secret-service.v1",
    "secret-format-unsupported",
  );
  const keyId = id(envelope.keyId);
  const box = object(envelope.box, ["nonce", "ciphertext", "tag"]);
  const material = await lookup([
    "lookup",
    "xdg:schema",
    "io.github.swingcosmic.AstraCredentialBroker.StorageKey",
    "application",
    "astra-credential-broker",
    "astra-key-format",
    "v1",
    "astra-key-id",
    keyId,
  ]).catch(() => {
    throw new BrokerError("secret-service-lookup-failed");
  });
  let key: Buffer | undefined;
  let pending: Buffer | undefined;
  try {
    const item = object(parseJson(material), ["keyId", "key"]);
    requireValue(item.keyId === keyId, "secret-service-key-missing");
    key = unb64(item.key, 32);
    const decipher = createDecipheriv("aes-256-gcm", key, unb64(box.nonce, 12));
    decipher.setAAD(
      Buffer.from(
        canonical([
          "astra-credential-broker.v1",
          "secret-service",
          keyId,
          "cli-secret:" + id(vaultId),
        ]),
      ),
    );
    decipher.setAuthTag(unb64(box.tag, 16));
    pending = decipher.update(unb64(box.ciphertext));
    return Buffer.concat([pending, decipher.final()]);
  } catch {
    throw new BrokerError("access-denied");
  } finally {
    pending?.fill(0);
    key?.fill(0);
    material.fill(0);
  }
}
