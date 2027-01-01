import axios from "axios";

import { logoutUtil } from "@/utils";
import { getToken } from "@/utils/token";
import {
  isProfileIncompleteResponse,
  sendToOnboarding,
} from "@/utils/profile-incomplete";

/** API to talk to, when the server named one. Unset: this site's own server */
const API_URL_KEY = "apiUrl";

function baseURL(apiUrl: string | null): string {
  return `${apiUrl ?? window.location.origin}/api/v1`;
}

export const http = axios.create({
  baseURL: baseURL(localStorage.getItem(API_URL_KEY)),
});

/** Send requests to this API (undefined: this site's) */
export function setApiUrl(apiUrl: string | undefined): void {
  if (apiUrl !== undefined && apiUrl !== "")
    localStorage.setItem(API_URL_KEY, apiUrl);
  else localStorage.removeItem(API_URL_KEY);
  http.defaults.baseURL = baseURL(apiUrl ?? null);
}

/** The API this dashboard talks to */
export function apiUrl(): string {
  return (http.defaults.baseURL ?? "").replace(/\/api\/v1$/, "");
}

/** Refused as a peer's user's: kept at their home (`MyUser.home` says where) */
export function keptAtHome(e: unknown): boolean {
  return (
    axios.isAxiosError(e) &&
    e.response?.status === 403 &&
    typeof (e.response.data as { home?: unknown } | undefined)?.home ===
      "string"
  );
}

export function getHttpErrorMessage(e: unknown): string {
  if (axios.isAxiosError(e)) {
    if (
      typeof e.response?.data?.message === "string" &&
      e.response.data.message !== ""
    ) {
      return e.response.data.message;
    } else if (e.message) {
      return e.message;
    }
  }
  return "An unexpected error happened";
}

const token = getToken();
if (token !== null) {
  http.defaults.headers.common["Authorization"] = `Bearer ${token}`;
}

const noLogOutURLs: string[] = [];

// If a response 401s, we assume the token is invalid and log out
http.interceptors.response.use(
  (response) => response,
  (error) => {
    if (isProfileIncompleteResponse(error.response)) {
      console.log("intercepted unfinished profile, go to onboarding");
      sendToOnboarding();
    }
    // The server names another API to talk to
    const apiUrl = error.response?.data?.apiUrl;
    if (error.response?.status === 401 && typeof apiUrl === "string") {
      setApiUrl(apiUrl);
      location.reload();
      return Promise.reject(error);
    }
    if (error.response.status === 401) {
      console.log("intercepted 401, log out");
      if (!noLogOutURLs.includes(error.response.config.url)) {
        logoutUtil();
      }
    }
    return Promise.reject(error);
  },
);
