import { s256 } from "../../tools/index.ts";

/** An app login's PKCE pair: send `challenge` to authorize, `verifier` to token */
export const codeVerifier = "test-verifier-".padEnd(43, "x");
export const challenge = {
  code_challenge: s256(codeVerifier),
  code_challenge_method: "S256",
};
