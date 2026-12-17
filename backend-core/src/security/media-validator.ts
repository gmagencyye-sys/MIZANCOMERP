import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { MizanApiError } from "../contracts/error-catalog.js";

/**
 * MIZAN ERP — Media Asset Binary & Metadata Security Validator (OD-2026-12-13-04)
 *
 * Security invariants:
 * - Strictly allows only JPEG, PNG, and WEBP (rejects SVG, HTML, scripts, executables).
 * - Inspects actual binary magic bytes (never trusts client MIME string or file extension).
 * - Enforces hard 5 MiB size limit (5,242,880 bytes).
 * - Computes canonical SHA-256 checksum on decoded payload and rejects checksum mismatch.
 * - Constructs path-traversal-proof private storage keys (no `..`, no leading `/`, no public URLs).
 */

export const MAX_MEDIA_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export interface ValidatedMediaPayload {
  readonly detectedMimeType: AllowedImageMimeType;
  readonly extension: "jpg" | "png" | "webp";
  readonly sizeBytes: number;
  readonly sha256Hex: string;
  readonly buffer: Buffer;
}

export function detectImageMimeFromMagicBytes(bytes: Uint8Array): AllowedImageMimeType | null {
  if (bytes.length < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

export function validateBase64ImageUpload(params: {
  readonly declaredMimeType: AllowedImageMimeType;
  readonly contentBase64: string;
  readonly expectedSha256Hex?: string;
}): ValidatedMediaPayload {
  const cleaned = params.contentBase64.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    throw new MizanApiError("VALIDATION_FAILED", "Image payload is not valid base64.", {
      field_errors: [{ path: "content_base64", code: "INVALID_BASE64", message: "Invalid base64 encoding." }],
    });
  }

  // Pre-decode upper-bound check to avoid memory blow-up
  const estimatedBytes = Math.floor((cleaned.length * 3) / 4);
  if (estimatedBytes > MAX_MEDIA_IMAGE_BYTES + 4) {
    throw new MizanApiError("VALIDATION_FAILED", `Image exceeds maximum allowed size of ${MAX_MEDIA_IMAGE_BYTES} bytes.`, {
      field_errors: [{ path: "content_base64", code: "FILE_TOO_LARGE", message: "Maximum image size is 5 MiB." }],
    });
  }

  const buffer = Buffer.from(cleaned, "base64");
  if (buffer.length === 0 || buffer.length > MAX_MEDIA_IMAGE_BYTES) {
    throw new MizanApiError("VALIDATION_FAILED", "Image size must be between 1 byte and 5 MiB.", {
      field_errors: [{ path: "content_base64", code: "INVALID_SIZE", message: "Size out of range (1..5242880 bytes)." }],
    });
  }

  const detectedMimeType = detectImageMimeFromMagicBytes(buffer);
  if (!detectedMimeType) {
    throw new MizanApiError(
      "VALIDATION_FAILED",
      "Unsupported or spoofed image binary signature. Only valid JPEG, PNG, and WEBP images are accepted.",
      {
        field_errors: [
          {
            path: "content_base64",
            code: "INVALID_MAGIC_BYTES",
            message: "Binary header does not match JPEG, PNG, or WEBP.",
          },
        ],
      }
    );
  }

  if (detectedMimeType !== params.declaredMimeType) {
    throw new MizanApiError(
      "VALIDATION_FAILED",
      `Declared MIME type '${params.declaredMimeType}' does not match detected binary signature '${detectedMimeType}'.`,
      {
        field_errors: [
          {
            path: "mime_type",
            code: "MIME_MISMATCH",
            message: `Expected '${detectedMimeType}'.`,
          },
        ],
      }
    );
  }

  const sha256Hex = createHash("sha256").update(buffer).digest("hex");
  if (params.expectedSha256Hex && params.expectedSha256Hex.toLowerCase() !== sha256Hex) {
    throw new MizanApiError("VALIDATION_FAILED", "Provided SHA-256 digest does not match decoded image bytes.", {
      field_errors: [{ path: "sha256_hex", code: "CHECKSUM_MISMATCH", message: "SHA-256 mismatch." }],
    });
  }

  const extension: "jpg" | "png" | "webp" =
    detectedMimeType === "image/jpeg" ? "jpg" : detectedMimeType === "image/png" ? "png" : "webp";

  return {
    detectedMimeType,
    extension,
    sizeBytes: buffer.length,
    sha256Hex,
    buffer,
  };
}

export function buildSafePrivateStorageKey(params: {
  readonly scopeType: "user_avatar" | "entity_logo" | "legal_entity_logo" | "site_logo";
  readonly ownerScopeId: string;
  readonly assetId: string;
  readonly extension: "jpg" | "png" | "webp";
}): string {
  const safeIdRegex = /^[a-zA-Z0-9-]{8,64}$/;
  if (!safeIdRegex.test(params.ownerScopeId) || !safeIdRegex.test(params.assetId)) {
    throw new MizanApiError("VALIDATION_FAILED", "Invalid identifier for private media storage key.");
  }
  const key = `private/${params.scopeType}/${params.ownerScopeId}/${params.assetId}.${params.extension}`;
  if (key.includes("..") || key.startsWith("/")) {
    throw new MizanApiError("VALIDATION_FAILED", "Unsafe storage key rejected.");
  }
  return key;
}

/**
 * Abstract private object storage port (CON-06: no paid GCS/S3 bucket provisioned yet).
 * Never returns public unauthenticated URLs — only authenticated private API references.
 */
export interface PrivateMediaStoragePort {
  putObject(storageKey: string, bytes: Buffer, mimeType: AllowedImageMimeType): Promise<void>;
  getObject(storageKey: string): Promise<{ readonly bytes: Buffer; readonly mimeType: AllowedImageMimeType } | null>;
}

export function createInMemoryPrivateMediaStorage(): PrivateMediaStoragePort {
  const objects = new Map<string, { readonly bytes: Buffer; readonly mimeType: AllowedImageMimeType }>();
  return {
    async putObject(storageKey, bytes, mimeType) {
      objects.set(storageKey, { bytes: Buffer.from(bytes), mimeType });
    },
    async getObject(storageKey) {
      return objects.get(storageKey) ?? null;
    },
  };
}

const SAFE_PRIVATE_STORAGE_KEY_REGEX =
  /^private\/(user_avatar|entity_logo|legal_entity_logo|site_logo)\/[a-zA-Z0-9-]{8,64}\/[a-zA-Z0-9-]{8,64}\.(jpg|png|webp)$/;

function resolveSafePrivatePath(baseDir: string, storageKey: string): string {
  if (!SAFE_PRIVATE_STORAGE_KEY_REGEX.test(storageKey) || storageKey.includes("..") || storageKey.includes("\0")) {
    throw new MizanApiError("VALIDATION_FAILED", "Rejected unsafe private media storage key.");
  }
  const canonicalBase = path.resolve(baseDir);
  const resolved = path.resolve(canonicalBase, storageKey);
  if (!resolved.startsWith(`${canonicalBase}${path.sep}`)) {
    throw new MizanApiError("VALIDATION_FAILED", "Path traversal attempt rejected.");
  }
  return resolved;
}

/**
 * Non-In-Memory private filesystem storage port for Node.js runtime until GCS bucket
 * provisioning is explicitly approved by the Owner (CON-06).
 * Enforces canonical directory containment, restrictive file permissions (0600/0700),
 * and re-verifies magic bytes on read.
 */
export function createLocalFilesystemPrivateMediaStorage(rootDir: string): PrivateMediaStoragePort {
  if (!rootDir || rootDir.trim().length === 0 || rootDir.includes("\0")) {
    throw new Error("PRIVATE_MEDIA_STORAGE_DIR must be a non-empty valid directory path.");
  }
  const canonicalBase = path.resolve(rootDir);

  return {
    async putObject(storageKey, bytes, mimeType) {
      const detected = detectImageMimeFromMagicBytes(bytes);
      if (!detected || detected !== mimeType) {
        throw new MizanApiError("VALIDATION_FAILED", "Refusing to store media whose bytes do not match declared MIME.");
      }
      const targetPath = resolveSafePrivatePath(canonicalBase, storageKey);
      await mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
      await writeFile(targetPath, bytes, { mode: 0o600 });
    },
    async getObject(storageKey) {
      const targetPath = resolveSafePrivatePath(canonicalBase, storageKey);
      try {
        const bytes = await readFile(targetPath);
        const detected = detectImageMimeFromMagicBytes(bytes);
        if (!detected) {
          throw new MizanApiError("INTERNAL", "Stored private media asset failed binary signature verification.");
        }
        return { bytes, mimeType: detected };
      } catch (err: unknown) {
        if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "ENOENT") {
          return null;
        }
        throw err;
      }
    },
  };
}

