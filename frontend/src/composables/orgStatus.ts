import { extensions } from "@/extensions";
import type { Org } from "@/types";

/** An org's status badge from the deployment: "" none, "active" all well */
export function useOrgStatus(org: Org): string {
  return extensions?.orgStatus(org) ?? "";
}
