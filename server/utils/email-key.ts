import { createHash } from "node:crypto";

/** Key of an email in the emails table: case and surrounding spaces don't count */
export function emailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}
