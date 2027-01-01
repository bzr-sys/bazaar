/**
 * The URI of the current Bazaar deployment
 */
export const bazaarUri =
  process.env.NODE_ENV === "development"
    ? "http://localhost:3377"
    : "https://cloud.bzr.dev";

/**
 * The URL path for sharing links
 */
export const linkPath = "/l/";

/**
 * The prefix when namespacing local storage variables
 */
export const namespacePrefix = "bazaar_";

/**
 * The key name of the access token
 */
export const tokenKeyName = `${namespacePrefix}token`;

/**
 * The key name of the API URI
 */
export const apiUriKeyName = `${namespacePrefix}api_uri`;

/**
 * The key name of the URI of the server keeping the user's own data, when it
 * isn't the API's (a data node)
 */
export const dataUriKeyName = `${namespacePrefix}data_uri`;

/**
 * The key name of the URI of the app's server, when the user logged in at
 * another one (their home, a peer of the app's)
 */
export const appUriKeyName = `${namespacePrefix}app_uri`;
