/**
 * Handles nobody can claim: roles and addresses that suggest
 * we speak, and names a URL or an email address might one day need.
 * Compared without underscores, so `a_dmin` is as taken as `admin`.
 * Handles that start with our name, or pair it with a role, are taken too.
 */
const reserved = new Set([
  // Roles
  "admin",
  "administrator",
  "root",
  "sysadmin",
  "superuser",
  "moderator",
  "mod",
  "staff",
  "team",
  "official",
  "verified",
  "owner",
  "system",
  "bot",
  // Trust
  "trust",
  "safety",
  "trustandsafety",
  "trustsafety",
  "moderation",
  "compliance",
  "verify",
  "verification",
  // Help and money
  "support",
  "help",
  "helpdesk",
  "security",
  "abuse",
  "billing",
  "payments",
  "payouts",
  "payment",
  "invoice",
  "invoices",
  "refund",
  "refunds",
  "checkout",
  "wallet",
  "sales",
  "legal",
  "privacy",
  "terms",
  "contact",
  "info",
  "press",
  "status",
  "noreply",
  "postmaster",
  "hostmaster",
  "webmaster",
  // Paths and hosts
  "api",
  "app",
  "apps",
  "www",
  "web",
  "mail",
  "email",
  "static",
  "assets",
  "files",
  "login",
  "logout",
  "signin",
  "signup",
  "auth",
  "oauth",
  "account",
  "settings",
  "dashboard",
  "docs",
  "blog",
  "profile",
  "profiles",
  "users",
  "orgs",
  "organizations",
  "teams",
  "internal",
  "webhook",
  "webhooks",
  "sdk",
  "cdn",
  "staging",
  "prod",
  "callback",
  "notifications",
  "purchases",
  "monetization",
  // Words
  "null",
  "undefined",
  "anonymous",
  "everyone",
  "nobody",
  "none",
  "true",
  "false",
]);

const brands = ["bazaar", "bzr"];

/** Words that, next to our name, make a handle look like it speaks for us */
const roles = [
  "official",
  "support",
  "help",
  "team",
  "staff",
  "admin",
  "mod",
  "security",
  "billing",
  "verified",
];

export function isReservedHandle(handle: string): boolean {
  const h = handle.toLowerCase().replaceAll("_", "");
  if (reserved.has(h)) return true;
  if (brands.some((b) => h.startsWith(b))) return true;
  return brands.some((b) => h.includes(b)) && roles.some((r) => h.includes(r));
}
