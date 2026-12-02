// Feature content for /features and /features/<slug>.
// Code snippets and `html` fields are trusted HTML (rendered with set:html).

export interface Feature {
  slug: string;
  /** Short name: breadcrumb, "other windows", list on /features */
  name: string;
  /** Row title on /features */
  title: string;
  color: string;
  status: string;
  /** Status pill colours when not STABLE */
  statusColor?: string;
  statusBorder?: string;
  /** /features row */
  summary: string;
  limit: string;
  listCode: string;
  /** Detail page */
  headline: [string, string];
  lead: string;
  docs: { label: string; href: string };
  secondary: { label: string; href: string };
  diagram: {
    label: string;
    source: { title: string; caption: string };
    targets: { name: string; caption: string }[];
  };
  cards: { title: string; text: string }[];
  code: { title: string; text: string; blocks: string[] };
  points: { title: string; html: string }[];
  limitsTitle: string;
  limits: { title: string; text: string }[];
}

const PAYOUT_COUNTRIES =
  "the US, EU, UK, Switzerland, Norway, Liechtenstein and Gibraltar";

export const features: Feature[] = [
  {
    slug: "login",
    name: "Login",
    title: "Login",
    color: "#eabf7d",
    status: "STABLE",
    summary:
      "Sign-up and log-in in one call, with a Bazaar account. No passwords, sessions or user table in your app. The user's database is created the first time they sign in.",
    limit: "Limit: every user needs a Bazaar account.",
    listCode: `<span class="hl-k">const </span>bzr = <span class="hl-k">new </span><span class="hl-t">BazaarApp</span>({ appId, loginRedirectUri })
bzr.<span class="hl-f">login</span>()
bzr.<span class="hl-f">onLogin</span>(() <span class="hl-k">=&gt; </span><span class="hl-f">render</span>())`,
    headline: ["Login is one call,", "not a user table."],
    lead: "Sign-up and log-in are the same call. The user signs in with their Bazaar account and your app gets their database. No passwords, sessions or user table to build or keep safe.",
    docs: { label: "Read the login docs", href: "/docs/features/auth" },
    secondary: { label: "See it in Battleship", href: "/apps" },
    diagram: {
      label:
        "Ana's one Bazaar account signs her in to every app, each with its own database in her account",
      source: { title: "Ana's account", caption: "one sign-in, every app" },
      targets: [
        { name: "Your app", caption: "her data for your app" },
        { name: "Buzz", caption: "her data for Buzz" },
        { name: "Banter", caption: "her data for Banter" },
      ],
    },
    cards: [
      {
        title: "One call for both",
        text: "A popup on Bazaar, falling back to a redirect if the browser blocks it. New users sign up in the same window.",
      },
      {
        title: "No passwords in your app",
        text: "Bazaar keeps the account. The SDK keeps the sign-in token in the browser. Your app never sees a password.",
      },
      {
        title: "Users bring their account along",
        text: "Someone who uses another Bazaar app already has an account. They sign in, not up.",
      },
    ],
    code: {
      title: "Three lines between a visitor and their data.",
      text: "Create the app with its ID, call login from a button, render when it lands. No auth server to run.",
      blocks: [
        `<span class="hl-c">// sign-up and log-in are one call
</span><span class="hl-k">const </span>bzr = <span class="hl-k">new </span><span class="hl-t">BazaarApp</span>({ appId, loginRedirectUri })
bzr.<span class="hl-f">onLogin</span>(() <span class="hl-k">=&gt; </span><span class="hl-f">render</span>())
button.<span class="hl-p">onclick</span> = () <span class="hl-k">=&gt; </span>bzr.<span class="hl-f">login</span>()`,
        `<span class="hl-c">// on page load, and when the user leaves
</span><span class="hl-k">if </span>(bzr.<span class="hl-f">isLoggedIn</span>()) <span class="hl-f">render</span>()
bzr.<span class="hl-f">logOut</span>()`,
      ],
    },
    points: [
      {
        title: "Popup or redirect",
        html: `Popup by default, with a redirect fallback. Pick <code class="mono">LoginType.REDIRECT</code> if your app can't use popups.`,
      },
      {
        title: "The user's database is ready",
        html: "No provisioning step. A collection is created in the user's account the first time your app uses it.",
      },
      {
        title: "Errors you can show",
        html: `<code class="mono">onLoginError</code> tells you when sign-in failed and why, so the user isn't left guessing.`,
      },
    ],
    limitsTitle: "What login won't do for you.",
    limits: [
      {
        title: "Your own account system",
        text: "Every user needs a Bazaar account. There's no email-and-password sign-up inside your app.",
      },
      {
        title: "Anonymous visitors",
        text: "Reading and writing data needs a signed-in user. Anonymous reads aren't supported.",
      },
      {
        title: "Roles on the account",
        text: "Who may do what is a grant on the data, not a role on the user. See Sharing.",
      },
    ],
  },
  {
    slug: "data",
    name: "Data",
    title: "Data & realtime",
    color: "#db9a59",
    status: "STABLE",
    summary:
      "Schema-less collections of JSON documents in the user's own database. Query, insert, subscribe: every open tab updates live.",
    limit: "Limit: no queries across users.",
    listCode: `<span class="hl-k">const </span>tasks = bzr.<span class="hl-f">collection</span>(<span class="hl-s">"tasks"</span>)
<span class="hl-k">await </span>tasks.<span class="hl-f">insertOne</span>({ <span class="hl-p">name</span>: <span class="hl-s">"Buy milk" </span>})
<span class="hl-k">await </span>tasks.<span class="hl-f">subscribeAll</span>({}, { <span class="hl-p">onAdd</span>: render })`,
    headline: ["Collections in the user's database,", "live in every tab."],
    lead: "Schema-less collections of JSON documents, created the first time you use them. Query, insert, update, subscribe. Every document sits in the database of the user who owns it, never in a table of yours.",
    docs: {
      label: "Read the collections docs",
      href: "/docs/features/collections",
    },
    secondary: { label: "See it in Banter", href: "/apps" },
    diagram: {
      label:
        "Ana's database sends every change to her tasks live to her laptop, her phone, and Sam, who has read access",
      source: { title: "Ana's database", caption: "tasks · notes · settings" },
      targets: [
        { name: "Laptop", caption: "tasks: live" },
        { name: "Phone", caption: "tasks: live" },
        { name: "Sam", caption: "tasks: read, live" },
      ],
    },
    cards: [
      {
        title: "Collections of JSON documents",
        text: "Like tables, without migrations. A collection appears the first time you use it. Add a TypeScript type if you want one.",
      },
      {
        title: "Filters, sorting, pages",
        text: "Equality, ranges, lists, and/or/not, nested fields. Order by any field and page through the results.",
      },
      {
        title: "Subscribe and stay in sync",
        text: "A subscription gets every add, change and delete, for a whole collection, a filter or one document.",
      },
    ],
    code: {
      title: "Four calls cover most apps.",
      text: "Insert, update, query, subscribe. A helper keeps a local array in sync, so the UI just renders it.",
      blocks: [
        `<span class="hl-k">const </span>tasks = bzr.<span class="hl-f">collection</span>(<span class="hl-s">"tasks"</span>)
<span class="hl-k">await </span>tasks.<span class="hl-f">insertOne</span>({ <span class="hl-p">name</span>: <span class="hl-s">"Buy milk"</span>, <span class="hl-p">done</span>: <span class="hl-k">false </span>})
<span class="hl-k">await </span>tasks.<span class="hl-f">updateOne</span>(id, { <span class="hl-p">done</span>: <span class="hl-k">true </span>})
<span class="hl-k">const </span>open = <span class="hl-k">await </span>tasks.<span class="hl-f">getAll</span>({ <span class="hl-p">done</span>: <span class="hl-k">false </span>})`,
        `<span class="hl-c">// keep an array in sync with the collection
</span><span class="hl-k">await </span>tasks.<span class="hl-f">subscribeAll</span>({}, <span class="hl-f">arrayMirrorSubscribeListener</span>(list))`,
      ],
    },
    points: [
      {
        title: "Server timestamps",
        html: `Write <code class="mono">"$now"</code> and the server fills in the UTC time, whatever the user's clock says.`,
      },
      {
        title: "Other owners' data",
        html: "A context opens another user's, an org's or the app's database with the same API. Access needs a grant.",
      },
      {
        title: "Rides out bad connections",
        html: "A subscription lasts over connection losses and replays what changed meanwhile.",
      },
    ],
    limitsTitle: "What collections can't do.",
    limits: [
      {
        title: "Queries across users",
        text: "Each query runs on one owner's database. No global leaderboards or analytics over everyone.",
      },
      {
        title: "Joins and server logic",
        text: "No joins, triggers or functions. Combine data in the app.",
      },
      {
        title: "Schema checks",
        text: "The server doesn't check a document's shape. Validate in the app, or narrow writes with a grant's filter.",
      },
    ],
  },
  {
    slug: "sharing",
    name: "Sharing",
    title: "Sharing",
    color: "#5fb3a8",
    status: "STABLE",
    summary:
      "Grant another user, an organization or anyone read or write on a collection, down to single documents. Nothing is copied; revoke and it's gone. Share links carry a grant, single-use if you like.",
    limit:
      'Limit: a careless "anyone" grant is still a leak. Review shares like code.',
    listCode: `<span class="hl-k">await </span>bzr.permissions.<span class="hl-f">create</span>({
  <span class="hl-p">collectionName</span>: <span class="hl-s">"lists"</span>,
  <span class="hl-p">granteeType</span>: <span class="hl-t">GranteeType</span>.<span class="hl-t">USER</span>, <span class="hl-p">granteeId</span>: friendId,
  <span class="hl-p">types</span>: [<span class="hl-t">PermissionType</span>.<span class="hl-t">READ</span>],
})`,
    headline: ["Sharing is a grant,", "not a rules file."],
    lead: "Everything starts private. The owner grants read or write to a person, an organization or anyone, on a collection or a single document. Nothing is copied, and the owner can take it back any time.",
    docs: {
      label: "Read the sharing docs",
      href: "/docs/features/permissions",
    },
    secondary: { label: "See it in Battleship", href: "/apps" },
    diagram: {
      label:
        "Ana's database grants a filtered read on her trip collection to Sam, a club, and anyone with a link",
      source: { title: "Ana's database", caption: "trip · notes · photos" },
      targets: [
        { name: "Sam", caption: "trip: read" },
        { name: "Hiking club", caption: "trip: read · write" },
        { name: "Link, 1 use", caption: "trip/day-1: read" },
      ],
    },
    cards: [
      {
        title: "Share with someone by ID or handle",
        text: "Pick them from the user's contacts, which follow them across every Bazaar app.",
      },
      {
        title: "Share with an organization",
        text: "Membership is checked on every request. Remove someone from the organization and their access ends.",
      },
      {
        title: "Public to every signed-in user",
        text: "For posts and profiles. Narrow it with a filter so only the documents you mean are public.",
      },
    ],
    code: {
      title: "Short enough to review. Even if your AI wrote it.",
      text: "One call, four fields you can read aloud: what, to whom, which access, which documents. No policy language to get subtly wrong.",
      blocks: [
        `<span class="hl-c">// Sam can read Ana's trip, nothing else
</span><span class="hl-k">await </span>bzr.permissions.<span class="hl-f">create</span>({
  <span class="hl-p">collectionName</span>: <span class="hl-s">"trip"</span>,
  <span class="hl-p">granteeType</span>: <span class="hl-t">GranteeType</span>.<span class="hl-t">USER</span>,
  <span class="hl-p">granteeId</span>: samId,
  <span class="hl-p">types</span>: [<span class="hl-t">PermissionType</span>.<span class="hl-t">READ</span>],
})`,
        `<span class="hl-c">// a link anyone can redeem once
</span><span class="hl-k">const </span>link = <span class="hl-k">await </span>bzr.permissions.links.<span class="hl-f">create</span>(template)
<span class="hl-f">share</span>(link.url)`,
      ],
    },
    points: [
      {
        title: "A URL that carries a permission",
        html: "Single-use by default, or set a limit. Your app gets an event when someone redeems it: the invite flow for games, lists and clubs.",
      },
      {
        title: "A paywall is a filter",
        html: `Use <code class="mono">"$purchases"</code> in a grant and buyers read what they paid for. Access ends when the purchase does.`,
      },
      {
        title: "Shared data stays realtime",
        html: "Subscribe to a collection someone shared with you and see their changes as they happen.",
      },
    ],
    limitsTitle: "What a grant can't protect you from.",
    limits: [
      {
        title: "A grant that's too wide",
        text: '"Anyone can read" on a private collection is still a leak. Review grants like you review code.',
      },
      {
        title: "An app that misuses what it can read",
        text: "App code runs with the user's sign-in. Bazaar blocks what wasn't granted, not what the app does with what was.",
      },
      {
        title: "Viewers without an account",
        text: "Every reader signs in with Bazaar. Anonymous reads aren't supported.",
      },
    ],
  },
  {
    slug: "social",
    name: "Social",
    title: "Social",
    color: "#e48f8f",
    status: "STABLE",
    summary:
      "Find people by handle, keep contacts, request connections. One address book shared by every Bazaar app, so your social app isn't empty on day one.",
    limit: "Limit: the network is small today.",
    listCode: `<span class="hl-k">const </span>ana = <span class="hl-k">await </span>bzr.social.<span class="hl-f">getUser</span>({ <span class="hl-p">handle</span>: <span class="hl-s">"ana" </span>})
<span class="hl-k">const </span>contacts = <span class="hl-k">await </span>bzr.social.contacts.<span class="hl-f">list</span>()`,
    headline: ["One address book,", "every Bazaar app."],
    lead: "Find people by handle, keep contacts, request connections. The contacts belong to the user and come along into every Bazaar app, so your social app isn't empty on day one.",
    docs: { label: "Read the social docs", href: "/docs/features/social" },
    secondary: { label: "See it in Buzz", href: "/apps" },
    diagram: {
      label:
        "Ana's contact list, shared by every Bazaar app: Sam is connected, Lee is a contact, Ben was found by handle",
      source: { title: "Ana's contacts", caption: "one list, every app" },
      targets: [
        { name: "Sam", caption: "connected" },
        { name: "Lee", caption: "contact" },
        { name: "@ben", caption: "found by handle" },
      ],
    },
    cards: [
      {
        title: "Look people up by handle",
        text: "Get a user by ID or handle and see their public name and handle.",
      },
      {
        title: "Contacts that follow the user",
        text: "A user adds someone once and finds them again in every Bazaar app.",
      },
      {
        title: "Connections for what's private",
        text: "An accepted connection shares details that aren't public, such as an email address.",
      },
    ],
    code: {
      title: "Pick a person, then share with them.",
      text: "The people picker runs in a popup on Bazaar. It hands your app the ID the user picked, ready for a grant.",
      blocks: [
        `<span class="hl-k">const </span>ana = <span class="hl-k">await </span>bzr.social.<span class="hl-f">getUser</span>({ <span class="hl-p">handle</span>: <span class="hl-s">"ana" </span>})
<span class="hl-k">const </span>contacts = <span class="hl-k">await </span>bzr.social.contacts.<span class="hl-f">list</span>()`,
        `<span class="hl-c">// let the user pick someone, then share with them
</span>bzr.social.<span class="hl-f">openPopup</span>((userId) <span class="hl-k">=&gt; </span>{
  bzr.permissions.<span class="hl-f">create</span>({
    <span class="hl-p">collectionName</span>: <span class="hl-s">"lists"</span>,
    <span class="hl-p">granteeType</span>: <span class="hl-t">GranteeType</span>.<span class="hl-t">USER</span>,
    <span class="hl-p">granteeId</span>: userId,
    <span class="hl-p">types</span>: [<span class="hl-t">PermissionType</span>.<span class="hl-t">READ</span>],
  })
})`,
      ],
    },
    points: [
      {
        title: "Contacts stay live",
        html: "Subscribe to the user's contacts and your list updates when they add someone.",
      },
      {
        title: "Managed in one place",
        html: "Users find people and manage contacts in a popup on Bazaar or in their dashboard, not in every app.",
      },
      {
        title: "A contact is a grantee",
        html: "A contact's user ID goes straight into a grant, so sharing with a friend is one more call.",
      },
    ],
    limitsTitle: "What social can't do yet.",
    limits: [
      {
        title: "A big network",
        text: "The network is small today. Your first users may not find their friends here yet.",
      },
      {
        title: "Feeds and followers",
        text: "There's no built-in feed or follower graph. Apps like Buzz build them from collections and grants.",
      },
      {
        title: "Strangers' email addresses",
        text: "Without an accepted connection you get a name and a handle, no email address.",
      },
    ],
  },
  {
    slug: "files",
    name: "Files",
    title: "Files",
    color: "#7fb0e0",
    status: "BETA",
    statusColor: "#7fb0e0",
    statusBorder: "#2f4a63",
    summary:
      "Photos and documents next to the data, in the owner's storage and counted in their quota. Share them like anything else.",
    limit: "Limit: 10 MB per file.",
    listCode: `<span class="hl-k">await </span>bzr.files.<span class="hl-f">upload</span>(file, { <span class="hl-p">path</span>: <span class="hl-s">"photos/" </span>})`,
    headline: ["Files next to the data,", "in the owner's storage."],
    lead: "Photos and documents live in the same account as the data, in folders, counted in the owner's quota. Share them with the same grants as collections.",
    docs: { label: "Read the files docs", href: "/docs/features/files" },
    secondary: { label: "See it in Benefactor", href: "/apps" },
    diagram: {
      label:
        "Ana's file storage shares a folder with Sam, unlocks files for buyers of a tier, and gives an image tag a short-lived URL",
      source: { title: "Ana's storage", caption: "photos/ · docs/" },
      targets: [
        { name: "Sam", caption: "photos/shared/: read" },
        { name: "Buyers", caption: "files of their tier: read" },
        { name: "An <img>", caption: "URL, expires in 1 hour" },
      ],
    },
    cards: [
      {
        title: "Up to 10 MB a file",
        text: "Upload into a folder with progress events. Attach up to 4 KB of your own metadata.",
      },
      {
        title: "URLs for images and video",
        text: "Get a short-lived URL for image tags, video and links. It stops working when the user loses access.",
      },
      {
        title: "Grants, like collections",
        text: "Share a folder by its path, or unlock files for buyers by their metadata.",
      },
    ],
    code: {
      title: "Upload, show, share.",
      text: "One call each. File grants use the reserved collection name _files, with the same filters as everywhere else.",
      blocks: [
        `<span class="hl-k">const </span>file = <span class="hl-k">await </span>bzr.files.<span class="hl-f">upload</span>(input.files[0], { <span class="hl-p">path</span>: <span class="hl-s">"photos/" </span>})
img.<span class="hl-p">src</span> = <span class="hl-k">await </span>bzr.files.<span class="hl-f">getUrl</span>(file.id)`,
        `<span class="hl-c">// Sam can read everything in photos/shared/
</span><span class="hl-k">await </span>bzr.permissions.<span class="hl-f">create</span>({
  <span class="hl-p">collectionName</span>: <span class="hl-s">"_files"</span>,
  <span class="hl-p">granteeType</span>: <span class="hl-t">GranteeType</span>.<span class="hl-t">USER</span>,
  <span class="hl-p">granteeId</span>: samId,
  <span class="hl-p">types</span>: [<span class="hl-t">PermissionType</span>.<span class="hl-t">READ</span>],
  <span class="hl-p">filter</span>: { <span class="hl-p">path</span>: { <span class="hl-p">$startsWith</span>: <span class="hl-s">"photos/shared/" </span>} },
})`,
      ],
    },
    points: [
      {
        title: "Counted in the owner's quota",
        html: "Files use the owner's storage, not yours. The free plan includes 100 MB of files.",
      },
      {
        title: "Live folders",
        html: "Subscribe to a path and see uploads, replacements and deletes as they happen.",
      },
      {
        title: "Uploaded pages can't run",
        html: "Opening a file URL downloads the file, whatever its type, so uploaded HTML never runs on Bazaar's domain.",
      },
    ],
    limitsTitle: "What files can't do yet.",
    limits: [
      {
        title: "Large files",
        text: "10 MB per file. Uploads and downloads have hourly limits per user and app.",
      },
      {
        title: "Permanent public links",
        text: "File URLs expire within 24 hours and stop working when the user loses access.",
      },
      {
        title: "A settled API",
        text: "Files are in beta. The API may still change.",
      },
    ],
  },
  {
    slug: "organizations",
    name: "Organizations",
    title: "Organizations",
    color: "#a993e0",
    status: "STABLE",
    summary:
      "An organization gets its own database, apart from any member's. Members sign in with their own Bazaar accounts, access is granted per collection, and the data stays when people leave.",
    limit: "Needs a Team plan or higher.",
    listCode: `<span class="hl-c">// the org's database, not a member's
</span><span class="hl-k">const </span>org = <span class="hl-k">await </span>bzr.<span class="hl-f">createContext</span>({ <span class="hl-p">ownerId</span>: orgId })
<span class="hl-k">const </span>updates = org.<span class="hl-f">collection</span>(<span class="hl-s">"updates"</span>)`,
    headline: ["The org's data,", "in the org's database."],
    lead: "An organization gets its own database, apart from any member's. Members sign in with their own Bazaar accounts, access is granted per collection, and the data stays when people leave.",
    docs: {
      label: "Read the organizations docs",
      href: "/docs/features/organizations",
    },
    secondary: { label: "Bazaar for teams", href: "/teams" },
    diagram: {
      label:
        "Acme Studio's organization database: Ana is an admin, Ben can read and write updates, Dan was removed and has no access",
      source: { title: "Acme Studio", caption: "updates · rota · kit" },
      targets: [
        { name: "Ana", caption: "admin" },
        { name: "Ben", caption: "updates: read · write" },
        { name: "Dan", caption: "removed · no access" },
      ],
    },
    cards: [
      {
        title: "Its own database",
        text: "Org data sits in the organization's account, not with whoever built the app or any member.",
      },
      {
        title: "Their own accounts",
        text: "Members sign in as themselves. Remove someone from the org and their access ends at once.",
      },
      {
        title: "Granted per collection",
        text: "Nobody gets implicit access, admins included. Grant read or write to the org, a team or a group.",
      },
    ],
    code: {
      title: "Same API, different owner.",
      text: "A context points the SDK at the org's database. Collections, files and grants work as they do for a user.",
      blocks: [
        `<span class="hl-c">// the org's database, not a member's
</span><span class="hl-k">const </span>org = <span class="hl-k">await </span>bzr.<span class="hl-f">createContext</span>({ <span class="hl-p">ownerId</span>: orgId })
<span class="hl-k">const </span>updates = org.<span class="hl-f">collection</span>(<span class="hl-s">"updates"</span>)`,
        `<span class="hl-c">// every member can read and post
</span><span class="hl-k">await </span>org.permissions.<span class="hl-f">create</span>({
  <span class="hl-p">collectionName</span>: <span class="hl-s">"updates"</span>,
  <span class="hl-p">granteeType</span>: <span class="hl-t">GranteeType</span>.<span class="hl-t">ORG</span>,
  <span class="hl-p">granteeId</span>: orgId,
  <span class="hl-p">types</span>: [<span class="hl-t">PermissionType</span>.<span class="hl-t">READ</span>, <span class="hl-t">PermissionType</span>.<span class="hl-t">INSERT</span>],
})`,
      ],
    },
    points: [
      {
        title: "Teams inside the org",
        html: "List the user's orgs and teams, and grant to one team instead of the whole org.",
      },
      {
        title: "Managed on Bazaar",
        html: "Orgs, members and admins are managed on Bazaar. Your app opens the management popup when a user needs it.",
      },
      {
        title: "The data outlives the builder",
        html: "Whoever built the app can leave. The app and the data keep working.",
      },
    ],
    limitsTitle: "What organizations don't cover.",
    limits: [
      {
        title: "A free plan",
        text: "An organization needs a Team plan or higher. Business adds per-member space and a 30-day audit log.",
      },
      {
        title: "Setup by members",
        text: "Only admins create collections and grants in org data, so an admin has to open your app first.",
      },
      {
        title: "SSO, not provisioning",
        text: "SAML SSO is available on Enterprise. SCIM provisioning isn't built: admins add and remove members.",
      },
    ],
  },
  {
    slug: "selling",
    name: "Selling",
    title: "Selling",
    color: "#8fc47e",
    status: "BETA · US & EU PAYOUTS",
    statusColor: "#8fc47e",
    statusBorder: "#3d5634",
    summary:
      "One-time purchases and subscriptions with checkout handled. A paywall is a permission filter: no webhooks, no entitlement table, no sync bugs. Buyers cancel in their dashboard.",
    limit: `Fees: 10% of each payment after tax + $0.30 (US) or €0.30 (EU), card processing included. Selling needs the Creator plan, or Business for an org. Payouts: sellers in ${PAYOUT_COUNTRIES}.`,
    listCode: `bzr.market.purchases.<span class="hl-f">openPopup</span>({ productId })
<span class="hl-c">// buyers of a tier can read its posts
</span><span class="hl-p">filter</span>: { <span class="hl-p">tiers</span>: { <span class="hl-p">$containsAny</span>: <span class="hl-s">"$purchases" </span>} }`,
    headline: ["A paywall is a permission,", "not a webhook."],
    lead: "One-time purchases and subscriptions, with checkout, tax and payouts run by Bazaar. Buyers get access through a permission filter, so there's no entitlement table to keep in sync.",
    docs: {
      label: "Read the selling docs",
      href: "/docs/features/market",
    },
    secondary: { label: "See it in Benefactor", href: "/apps" },
    diagram: {
      label:
        "Lee's database sells a monthly subscription and an e-book: subscribers read the posts, a canceled subscription has no access, e-book buyers keep it for good",
      source: { title: "Lee's database", caption: "posts · e-book" },
      targets: [
        { name: "$10 a month", caption: "posts: read" },
        { name: "Canceled", caption: "no access" },
        { name: "$20 once", caption: "e-book: read, for good" },
      ],
    },
    cards: [
      {
        title: "One-time or subscription",
        text: "A name, a price from $1 (US) or €1 (EU) and a repeat interval. Group tiers so subscribers can switch between them.",
      },
      {
        title: "A popup on Bazaar",
        text: "Buyers pay, change and cancel in a popup or in their dashboard. Your app has no payment backend.",
      },
      {
        title: "Paid content is a filter",
        text: 'Use "$purchases" in a grant and buyers read what they paid for. Access ends when the purchase does.',
      },
    ],
    code: {
      title: "Sell in two calls.",
      text: "Open checkout for a product. Grant read on the posts whose tiers the buyer has bought.",
      blocks: [
        `bzr.market.purchases.<span class="hl-f">openPopup</span>({ productId })`,
        `<span class="hl-c">// buyers of a tier can read its posts
</span><span class="hl-k">await </span>bzr.permissions.<span class="hl-f">create</span>({
  <span class="hl-p">collectionName</span>: <span class="hl-s">"posts"</span>,
  <span class="hl-p">granteeType</span>: <span class="hl-t">GranteeType</span>.<span class="hl-t">ANY</span>,
  <span class="hl-p">types</span>: [<span class="hl-t">PermissionType</span>.<span class="hl-t">READ</span>],
  <span class="hl-p">filter</span>: { <span class="hl-p">tiers</span>: { <span class="hl-p">$containsAny</span>: <span class="hl-s">"$purchases" </span>} },
})`,
      ],
    },
    points: [
      {
        title: "Tax handled",
        html: "Bazaar charges the buyer and collects and pays the VAT or sales tax due in their country. Prices include it.",
      },
      {
        title: "One fee, processing included",
        html: "10% of each payment after tax + $0.30 (US) or €0.30 (EU), card processing included. The app's owner may add an app fee of up to 5%.",
      },
      {
        title: "Payouts",
        html: `The seller's share is held 90 days, then paid out once at least $25 (US) or €25 (EU) is due, to sellers in ${PAYOUT_COUNTRIES}.`,
      },
    ],
    limitsTitle: "What selling needs, and can't do.",
    limits: [
      {
        title: "A free plan",
        text: "Selling needs the Creator plan, or Business for an org.",
      },
      {
        title: "Sellers everywhere",
        text: `Payouts go only to sellers in ${PAYOUT_COUNTRIES}.`,
      },
      {
        title: "Price changes",
        text: "A product's price is fixed. Create a new product for a new price.",
      },
    ],
  },
];
