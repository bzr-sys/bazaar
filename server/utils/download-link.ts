/**
 * Download links: a dashboard export the browser fetches itself, to disk,
 * without the login header. `?link=` holds a JWT signed with `FILE_URL_SECRET`
 * (HS256) naming the user and the path, good for a minute. The route checks
 * permissions as with a login.
 */
import jwt from "jsonwebtoken";

const AUDIENCE = "bazaar-download";
export const DOWNLOAD_LINK_SECONDS = 60;

/** API paths, under `/api/v1`, a link may be made for: exports */
export const DOWNLOADS = [
  /^\/databases\/[^/]+(\/files)?$/,
  /^\/organizations\/[^/]+\/databases\/[^/]+(\/files)?$/,
];

export const downloadLinkInvalidMessage =
  "Download link invalid or expired: download again";

export function signDownloadLink(
  user: string,
  path: string,
  secret: string,
): string {
  return jwt.sign({ user, path, aud: AUDIENCE }, secret, {
    algorithm: "HS256",
    expiresIn: DOWNLOAD_LINK_SECONDS,
  });
}

/** The user a link signed with `secret` is for, if it's for `path` */
export function verifyDownloadLink(
  token: string,
  path: string,
  secret: string,
): string | null {
  let payload: string | jwt.JwtPayload;
  try {
    payload = jwt.verify(token, secret, {
      algorithms: ["HS256"],
      audience: AUDIENCE,
    });
  } catch {
    return null;
  }
  if (typeof payload === "string") return null;
  const { user, path: signed } = payload as Record<string, unknown>;
  if (typeof user !== "string" || signed !== path) return null;
  return user;
}
