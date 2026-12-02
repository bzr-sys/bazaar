/**
 * What a deployment adds to the dashboard: its pages, and fields on these.
 * It starts the dashboard with them (`startDashboard`); without, none.
 */
import type { Component } from "vue";
import type { RouteLocationRaw, RouteRecordRaw } from "vue-router";
import type { MyUser, Org } from "@/types";

export interface DashboardExtensions {
  /** Routes, before the catch-all */
  routes: RouteRecordRaw[];
  /** Main nav links, after Organizations */
  nav: { name: string; label: string; path: string }[];
  /** Links in the account menu, after Account */
  menu: { name: string; label: string }[];
  /** Cards on the account page, after the profile */
  accountCards: Component[];
  /** Whether a user or org may list apps on its profile */
  mayList(entity: object): boolean;
  /** Whether an org takes more members */
  takesMembers(org: Org): boolean;
  /** An org's status badge: "" none, "active" all well */
  orgStatus(org: Org): string;
  /** Actions on an org; props `org`, `isModal`, `compact` (a list row) */
  orgActions: Component;
  /** The app's field for its fee on sales; `v-model` the fee, prop `app` */
  appFeeField: Component;
  /** A note under the app's public listing; prop `app` */
  appListingNote: Component;
  /** A badge next to a profile's name; prop `profile` */
  profileBadge: Component;
  /** Where a new org's creator goes next; null: the org page */
  afterOrgCreated(orgId: string, isModal: boolean): RouteLocationRaw | null;
  /** Where to get more storage; null: nowhere */
  moreSpace: RouteLocationRaw | null;
  /**
   * More fields in the profile form (onboarding). Their `v-model` is what
   * they add to the request.
   */
  profileFields: Component;
  /** More fields in the create-org form, like `profileFields` */
  orgFields: Component;
  /** More read-only fields on the account page, after the user ID; prop `info` */
  accountFields: Component;
  /** More details on an org's card, after its ID; prop `org` */
  orgDetails: Component;
  /**
   * Whether the account is busy: everything is refused for a while, so errors
   * aren't shown and the account page says why
   */
  accountBusy(info: MyUser): boolean;
  /** The site logins are on, when it may not be this one; null: this one */
  loginSite(): Promise<string | null>;
  /** Adds to the URL an app's login goes back to (the app's SDK reads it) */
  appReturn(back: URL): void;
}

/** The running dashboard's extensions; set once by `startDashboard` */
export let extensions: DashboardExtensions | undefined;

export function setExtensions(added: DashboardExtensions | undefined): void {
  extensions = added;
}
