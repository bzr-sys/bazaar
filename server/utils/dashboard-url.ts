/** The dashboard's URL (`DASHBOARD_URL`), without a trailing slash */
export function dashboardUrl(): string | undefined {
  const url = process.env.DASHBOARD_URL;
  return url == null || url === "" ? undefined : url.replace(/\/+$/, "");
}
