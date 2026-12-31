/**
 * This server's tables of the bazaar system database, raw. Only the store
 * layer (bazaar/stores.ts) and jobs over this server's rows use them;
 * everything else goes through the stores.
 */
import type { TableDB } from "../db/table/types.ts";
import type {
  UserRecord,
  TeamRecord,
  Organization,
  HandleRecord,
  SlugRecord,
  PeerAppRecord,
  VouchRecord,
  RegistryRecord,
  EmailRecord,
  DomainRecord,
  App,
  Contact,
  ConnectionRequest,
  GrantedPermissionRecord,
  LinkRecord,
  NotificationRecord,
  NotificationSettingsRecord,
  BlockedUserRecord,
  PushSubscriptionRecord,
  ProductRecord,
  PurchaseRecord,
  AppAuthRecord,
  SessionRecord,
  ApiUsageRecord,
  BytesServedRecord,
  SentEmailRecord,
} from "../types/db-records.ts";
import { collectionNames as n } from "../db/names.ts";
import { createTableStore, type FullStore } from "./store.ts";
import { withTables, type Tables } from "./schemas.ts";

export interface LocalStores {
  users: FullStore<UserRecord>;
  teams: FullStore<TeamRecord>;
  orgs: FullStore<Organization>;
  handles: FullStore<HandleRecord>;
  slugs: FullStore<SlugRecord>;
  peerApps: FullStore<PeerAppRecord>;
  vouches: FullStore<VouchRecord>;
  registry: FullStore<RegistryRecord>;
  emails: FullStore<EmailRecord>;
  contacts: FullStore<Contact>;
  connectionRequests: FullStore<ConnectionRequest>;
  apps: FullStore<App>;
  appAuths: FullStore<AppAuthRecord>;
  sessions: FullStore<SessionRecord>;
  links: FullStore<LinkRecord>;
  notifications: FullStore<NotificationRecord>;
  notificationSettings: FullStore<NotificationSettingsRecord>;
  blockedUsers: FullStore<BlockedUserRecord>;
  pushSubscriptions: FullStore<PushSubscriptionRecord>;
  products: FullStore<ProductRecord>;
  purchases: FullStore<PurchaseRecord>;
  grantedPermissions: FullStore<GrantedPermissionRecord>;
  domains: FullStore<DomainRecord>;
  sentEmails: FullStore<SentEmailRecord>;
  apiUsage: FullStore<ApiUsageRecord>;
  bytesServed: FullStore<BytesServedRecord>;
}

const all = [
  "getById",
  "getMany",
  "getAll",
  "insert",
  "update",
  "delete",
  "deleteAll",
  "subscribeAll",
] as const;

/** A table of `tables` as a store */
export function tableStore<T>(
  db: TableDB,
  tables: Tables,
  name: string,
): FullStore<T> {
  return createTableStore<T, keyof FullStore<T>>(
    db,
    name,
    tables.schemas[name]!,
    all,
  );
}

export function createLocalStores(
  db: TableDB,
  tables: Tables = withTables(),
): LocalStores {
  const t = <T>(name: string): FullStore<T> => tableStore<T>(db, tables, name);
  return {
    users: t(n.users),
    teams: t(n.teams),
    orgs: t(n.organizations),
    handles: t(n.handles),
    slugs: t(n.slugs),
    peerApps: t(n.peerApps),
    vouches: t(n.vouches),
    registry: t(n.registry),
    emails: t(n.emails),
    contacts: t(n.contacts),
    connectionRequests: t(n.connection_requests),
    apps: t(n.apps),
    appAuths: t(n.app_authorizations),
    sessions: t(n.sessions),
    links: t(n.links),
    notifications: t(n.notifications),
    notificationSettings: t(n.notification_settings),
    blockedUsers: t(n.blocked_users),
    pushSubscriptions: t(n.push_subscriptions),
    products: t(n.products),
    purchases: t(n.purchases),
    grantedPermissions: t(n.granted_permissions),
    domains: t(n.domains),
    sentEmails: t(n.sent_emails),
    apiUsage: t(n.api_usage),
    bytesServed: t(n.bytes_served),
  };
}
