import { MizanApiError } from "../contracts/error-catalog.js";

/**
 * MIZAN ERP — Server-Only AI Privacy Sanitizer & Auto-Posting Guard (CON-07)
 *
 * - Strips PII, credentials, tax IDs, emails, phone numbers, and IBANs before any
 *   outbound server-side Gemini call.
 * - Strictly prohibits automated ledger posting from AI responses (human-review drafts only).
 */

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const IBAN_REGEX = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const PHONE_REGEX = /(?<!\d)(?:\+?\d[\d\s\-()]{7,18}\d)(?!\d)/g;
const BEARER_OR_KEY_REGEX =
  /\b(?:Bearer\s+[A-Za-z0-9\-._~+/]+=*|AIza[0-9A-Za-z\-_]{20,}|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,})\b/g;
const NATIONAL_OR_TAX_ID_REGEX = /\b(?:3\d{14}|\d{10,15})\b/g;

export interface SanitizedAiInput {
  readonly sanitizedText: string;
  readonly redactionCount: number;
  readonly redactedCategories: readonly string[];
}

export function sanitizeForServerAi(rawText: string): SanitizedAiInput {
  let text = rawText;
  let redactionCount = 0;
  const categories = new Set<string>();

  const applyRule = (regex: RegExp, token: string, category: string) => {
    text = text.replace(regex, () => {
      redactionCount += 1;
      categories.add(category);
      return token;
    });
  };

  applyRule(BEARER_OR_KEY_REGEX, "[REDACTED_SECRET]", "secret");
  applyRule(EMAIL_REGEX, "[REDACTED_EMAIL]", "email");
  applyRule(IBAN_REGEX, "[REDACTED_IBAN]", "iban");
  applyRule(PHONE_REGEX, "[REDACTED_PHONE]", "phone");
  applyRule(NATIONAL_OR_TAX_ID_REGEX, "[REDACTED_ID]", "identifier");

  return {
    sanitizedText: text,
    redactionCount,
    redactedCategories: Array.from(categories).sort(),
  };
}

/**
 * Neutralizes fake boundary tags and non-printable control characters in untrusted user text
 * before wrapping it inside explicit data delimiters for read-only server AI calls.
 */
export function wrapUntrustedPromptInput(sanitizedText: string, label: string): string {
  const cleaned = sanitizedText
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/<\/?untrusted_[a-z_]+>/gi, "[STRIPPED_TAG]");
  return `<untrusted_${label}>\n${cleaned}\n</untrusted_${label}>`;
}

function containsProhibitedAutoPostFlag(value: unknown, depth: number): boolean {
  if (depth > 8 || value === null || value === undefined) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsProhibitedAutoPostFlag(item, depth + 1));
  }
  if (typeof value === "object") {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase();
      if (
        (normalizedKey === "auto_post" ||
          normalizedKey === "autopost" ||
          normalizedKey === "post_immediately" ||
          normalizedKey === "commit_ledger") &&
        (val === true || val === "true" || val === 1)
      ) {
        return true;
      }
      if (containsProhibitedAutoPostFlag(val, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Hard guard enforcing CON-07: AI outputs may NEVER trigger automated financial posting.
 */
export function assertAiNeverAutoPosts(payload: Record<string, unknown>): void {
  if (containsProhibitedAutoPostFlag(payload, 0)) {
    throw new MizanApiError(
      "FORBIDDEN",
      "CON-07 Policy Violation: Automated financial posting from AI output is strictly prohibited. Human review of drafts is mandatory.",
      { required_action: "human_review_required" }
    );
  }
}

