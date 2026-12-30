/**
 * Tokens of upload links (`POST /apps/:appId/deploys/upload-link`): JWTs signed
 * with `FILE_URL_SECRET`, as file URLs are, with an audience of their own.
 * What the tool may do isn't in the token: the upload checks its login again.
 */
import jwt from "jsonwebtoken";
import { uuidv7 } from "uuidv7";

const AUDIENCE = "bazaar-site-upload";

export const UPLOAD_LINK_SECONDS = 10 * 60;

export type UploadClaims = {
  /** The link's ID, a UUIDv7: a later link's is greater */
  link: string;
  user: string;
  app: string;
  /** The tool login it was made for: the link ends with it */
  grant: string;
};

export function signUploadToken(
  claims: Omit<UploadClaims, "link">,
  secret: string,
): string {
  return jwt.sign({ ...claims, link: uuidv7(), aud: AUDIENCE }, secret, {
    algorithm: "HS256",
    expiresIn: UPLOAD_LINK_SECONDS,
  });
}

/** The claims of a link's token signed with `secret`, or null */
export function verifyUploadToken(
  token: string,
  secret: string,
): UploadClaims | null {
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
  const { link, user, app, grant } = payload as Record<string, unknown>;
  if (
    typeof link !== "string" ||
    typeof user !== "string" ||
    typeof app !== "string" ||
    typeof grant !== "string"
  ) {
    return null;
  }
  return { link, user, app, grant };
}
