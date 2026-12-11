// Easter egg on the homepage: clicking the footer's "© <year>" moves the site a
// year ahead, through Doctorow's stages of enshittification, until it dies.
// Year 0 is the current year; texts name later years by offset.

/** Per key: a value for each year 0–4. Year 0 is read from the page; null keeps the previous year's value. */
export type Texts = Record<string, (string | null)[]>;

export const STAGES = [
  "Good to users",
  "Squeeze the users",
  "Lock the doors",
  "Squeeze the builders",
  "Squeeze for shareholders",
  "Die",
];

/** Which of the five stages in the strip each year is on */
export const STEP = [0, 1, 1, 2, 3, 4];

export const NOW = [
  "",
  "Year 2 of 6. You, the user, are being squeezed for the business customers.",
  "Year 3 of 6. Leaving got expensive, so the squeeze can continue.",
  "Year 4 of 6. The users are locked in. Now the builders get squeezed.",
  "Year 5 of 6. Everything left goes to shareholders. Next year: nothing.",
];

/** How far the warm colors have drained to grey, per year */
export const DRAIN = [0, 0.3, 0.55, 0.8, 1];

/** Shown only in some years */
export const SHOWN: Record<string, boolean[]> = {
  banner: [false, false, true, true, true],
  note: [false, true, true, true, true],
  cmanage: [false, true, true, true, true],
};

const rot = (s: string) => `<span class="rot">${s}</span>`;

const nav = (items: [string, string, boolean?][]) =>
  items
    .map(
      ([label, href, hot]) =>
        `<a href="${href}" class="nl"${hot ? ' style="color: var(--rot)"' : ""}>${label}</a>`,
    )
    .join("");

const chip = (c: string, label: string) =>
  `<span class="chip"><span class="fw" style="--c: ${c}"></span>${label}</span>`;
const baseChips: [string, string][] = [
  ["#eabf7d", "Login"],
  ["#db9a59", "Data &amp; realtime"],
  ["#5fb3a8", "Sharing"],
  ["#e48f8f", "Social"],
  ["#7fb0e0", "Files"],
  ["#a993e0", "Organizations"],
  ["#8fc47e", "Selling"],
];
const chips = (extra: [string, string][] = []) =>
  [...baseChips, ...extra].map(([c, l]) => chip(c, l)).join("");

const hl = (cls: string, s: string) => `<span class="hl-${cls}">${s}</span>`;

type Item = [string, string, ("new" | "cut")?];
const col = (tone: string, label: string, items: Item[]) =>
  `<div class="rm-col ${tone}"><span class="eb">${label}</span>${items
    .map(
      ([name, text, mark]) =>
        `<div class="rm-item ${mark ?? ""}"><strong>${name}</strong><span class="mut">${text}</span></div>`,
    )
    .join("")}</div>`;

export function texts(y0: number, code0: string): Texts {
  const codePartners =
    "\n\n" +
    hl("r", `// partners get a copy (on by default since ${y0 + 1})\n`) +
    hl("k", "await ") +
    "bzr.partners." +
    hl("f", "share") +
    "(notes)";
  const codeBill =
    "\n" +
    hl("r", `// new in ${y0 + 3}: 4¢ per user per month\n`) +
    hl("k", "await ") +
    "bzr.billing." +
    hl("f", "chargeSeat") +
    "(user)\n" +
    hl("k", "await ") +
    "bzr.ai." +
    hl("f", "train") +
    "(notes)";
  const codeDead =
    hl(
      "r",
      "// @bzr/bazaar is deprecated.\n// Migrate to the Platform SDK. Contact sales for access.\n\n",
    ) +
    hl("k", "const ") +
    "platform = " +
    hl("k", "new ") +
    hl("t", "PlatformClient") +
    "({ licenseKey })\nplatform." +
    hl("f", "ingest") +
    "(users)";

  const host: Item = [
    "Static hosting",
    "Upload your app’s build and get an address. Frontend and data in one place.",
  ];
  const cli: Item = [
    "Command line",
    "Manage your apps, data and permissions from the terminal and in scripts.",
  ];
  const tables: Item = [
    "Tables and transactions",
    "Tables with typed columns, and several writes that succeed or fail together.",
  ];
  const mail: Item = [
    "Email your users",
    "Send email to people in your app by user ID. Each one comes with a partner offer underneath.",
    "new",
  ];
  const notify: Item = [
    "Notify your users",
    "Tell someone that something happened. Up to nine a day, some of them ours.",
    "new",
  ];

  const roadmap = [
    null,
    col("dev", "DEVELOPING", [
      host,
      [
        "Partner data sharing",
        "Your users’ data, shared with 1,412 partners. On by default.",
        "new",
      ],
      cli,
    ]) +
      col("test", "TESTING", [mail, notify]) +
      col("explore", "EXPLORING", [
        [
          "End-to-end encryption",
          "Data only you and the people you share with can read. Not even us.",
        ],
        [
          "Data across apps",
          "Move your data from one app into another, or let two apps share it.",
        ],
        tables,
      ]),
    col("dev", "DEVELOPING", [
      [
        "Export, Enterprise edition",
        "Download your own data. Contact sales.",
        "new",
      ],
      host,
      [
        "Bring your own backend",
        "Paused. Your data is safest where it is.",
        "cut",
      ],
    ]) +
      col("test", "TESTING", [mail, notify]) +
      col("explore", "EXPLORING", [
        [
          "End-to-end encryption",
          "On hold. Not compatible with partner value.",
          "cut",
        ],
        ["Data across apps", "Shelved. Data stays in the app it’s in.", "cut"],
        tables,
      ]),
    col("dev", "DEVELOPING", [
      [
        "Per-seat billing",
        "Every user of your app is a seat on your invoice.",
        "new",
      ],
      [
        "Bazaar AI",
        "Models trained on your users’ data. Builders can opt out on Enterprise.",
        "new",
      ],
      [
        "Command line",
        "Manage your apps, data and invoices from the terminal. Now with <code>bzr pay</code>.",
        "new",
      ],
    ]) +
      col("test", "TESTING", [
        ["Ads in your app", "Revenue share: 90/10, in our favor.", "new"],
        ["Growth tax", "4¢ per user, every month, on every app.", "new"],
      ]) +
      col("explore", "EXPLORING", [
        ["Data across companies", "Your users’ data, sold in bundles.", "new"],
        ["End-to-end encryption", "Removed from the roadmap.", "cut"],
        [
          "Tables and transactions",
          "Tables with typed columns, priced per column.",
          "new",
        ],
      ]),
    col("dev", "DIVESTING", [
      [
        "The apps",
        "Battleship, Buzz, Banter and friends are finding new homes.",
        "new",
      ],
      [
        "The SDK",
        "Replaced by the Platform SDK, for qualified partners.",
        "new",
      ],
    ]) +
      col("test", "SUNSETTING", [
        ["Free", "Q3.", "new"],
        ["Support", "Q2.", "new"],
        ["This roadmap", "Q1.", "new"],
      ]) +
      col("explore", "EXPLORING", [
        [
          "Strategic alternatives",
          "We’re excited about what’s next for our shareholders.",
          "new",
        ],
      ]),
  ];

  return {
    banner: [
      null,
      null,
      "Export is now an Enterprise feature. <u>Contact sales</u>",
      "Pricing is now per user. Your users’ data improves our AI. <u>Learn more</u>",
      "bazaar is joining a family of brands. Nothing changes.*",
    ],
    nav: [
      null,
      nav([
        ["How it works", "/how-it-works"],
        ["Features", "/features"],
        ["Apps", "/apps"],
        ["Use cases", "/use-cases"],
        ["Pricing", "/pricing"],
        ["Docs", "/docs"],
        ["Partners", "#", true],
      ]),
      null,
      nav([
        ["How it works", "/how-it-works"],
        ["Features", "/features"],
        ["Bazaar AI", "#", true],
        ["Pricing", "/pricing"],
        ["Partners", "#"],
        ["Docs", "/docs"],
      ]),
      nav([
        ["Platform", "#"],
        ["Solutions", "#"],
        ["Investors", "#"],
        ["Careers", "#"],
      ]),
    ],
    navcta: [null, null, null, "Talk to sales"],
    h1: [
      null,
      'The app is yours. <span class="bronze">The data is theirs</span><span class="ast sm">*</span>',
      'The app is yours. <span class="bronze">The data is theirs</span><span class="ast">*</span>',
      'The app is yours. <span class="rot">So is the bill.</span>',
      'The app is ours. <span class="rot">The data is ours.</span>',
    ],
    note: [
      null,
      "* As described in our updated Privacy Policy. 47 pages, effective yesterday.",
      "* To look at. Downloading it is an Enterprise feature.",
      "* See footnote in your next invoice.",
      "* Except the terms, the prices, the plans, the name and the data.",
    ],
    lede: [
      null,
      "Bazaar is a backend where every user owns their own database. Your app is a static site that works inside it, with their permission (granted by default). Login, realtime data, files, sharing and partner offers from one SDK.",
      "Every user owns their own database, and can visit it any time from the dashboard. Taking it with them is part of Bazaar Enterprise.",
      "Every user is now a seat, billed to you. Their data trains models that make your app smarter, and ours more valuable. Builders can opt out on Enterprise.",
      "An end-to-end data monetization platform for the user economy. Trusted by 4 of the 5 companies you’d expect.",
    ],
    btn1: [null, null, null, "Talk to sales"],
    btn2: [
      null,
      null,
      "Hear the catch (Enterprise) ↓",
      "Book a demo",
      "Investor relations",
    ],
    npmNote: [
      null,
      null,
      null,
      "React, Vue or plain JS · billed per user",
      "License key required",
    ],
    users: [
      null,
      null,
      '<span class="mut">Using a Bazaar app?</span> What your account is for (for now) →',
      null,
      '<span class="mut">Using a Bazaar app?</span> What you are for →',
    ],
    appLbl: [null, null, null, null, "OUR APP"],
    appTitle: [null, null, null, null, "Formerly yours"],
    perm: [
      null,
      "with permission*",
      "with permission (to look)",
      "with permission + ours",
      "regardless",
    ],
    sA: [null, null, null, null, "User 48211"],
    sB: [null, null, null, null, "User 48212"],
    sC: [null, null, null, null, "User 48213"],
    sAx: [
      null,
      "notes · photos · trip · partners",
      null,
      "notes · photos · training set",
      "asset",
    ],
    sBx: [null, "notes · partners", null, "notes · training set", "asset"],
    sCx: [null, null, null, null, "asset"],
    legend: [
      null,
      null,
      null,
      '<span><span class="w on"></span><span class="mono mut">signed in</span></span><span><span class="save"></span><span class="mono mut">a save syncing</span></span><span><span class="w on" style="background: var(--rot); border-color: var(--rot)"></span><span class="mono mut">used for training</span></span>',
      '<span><span class="w on"></span><span class="mono mut">monetized</span></span>',
    ],
    appsCap: [
      null,
      null,
      null,
      "Running on Bazaar, billed per user",
      "Formerly running on Bazaar",
    ],
    audH: [
      null,
      null,
      null,
      "You’ve built the frontend. Here’s the invoice.",
      "You’ve built the frontend. We’ll take it from here.",
    ],
    a1t: [null, null, null, "Your side project gets a bill per user."],
    a1x: [
      null,
      null,
      null,
      "Real logins, sync and sharing as a static site. If it takes off, so does your invoice.",
    ],
    a1m: [null, null, null, "How the bill grows →"],
    a2t: [null, null, null, "The backend that trains on your users."],
    a2x: [
      null,
      null,
      null,
      "No shared table for a generated rule to leave open. We keep one for you.",
    ],
    a3t: [
      null,
      null,
      "Share what you build. Up to 3 apps.",
      "Share what you build. Get a bill.",
    ],
    a3x: [
      null,
      null,
      "The roster, the packing list, the homework tracker. Members keep their own data, inside 3 apps on Free.",
      "The roster, the packing list, the homework tracker. Each member is a seat.",
    ],
    a4t: [null, "Multiplayer, with ads between turns."],
    a4x: [
      null,
      "Each player keeps their half of the game in their own database. Partners see both halves.",
    ],
    billH: [
      null,
      null,
      null,
      "Two users or two million. " + rot("Your bill moves."),
      "Two users or two million. " + rot("Let’s talk."),
    ],
    billP: [
      null,
      null,
      null,
      "Every user is now a seat at 4¢ a month, billed to you. The free plan still covers casual use, for your users. Not for you.",
      "Pricing for platform partners is available on request.",
    ],
    billGo: [null, null, null, "Who pays for what: you →", "Contact sales →"],
    b1: [null, null, null, rot("$0.40"), "Ask"],
    b2: [null, null, null, rot("$400"), "Ask"],
    b3: [null, null, null, rot("$40,000"), "Ask"],
    relH: [
      null,
      null,
      'Your users own the backend. Sounds limiting? <span class="liberating rot">It is now.</span>',
      null,
      'We own the backend. Sounds limiting? <span class="liberating rot">That’s the point.</span>',
    ],
    relP: [
      null,
      null,
      null,
      "You give up the god-view of everyone’s data. We kept it.",
    ],
    r0: [null, null, null, null, rot("public by default")],
    r1: [null, null, rot("Enterprise only"), null, rot("by fax")],
    r2: [null, null, null, rot("all on you")],
    r3: [null, null, null, rot("we have one now"), rot("for sale")],
    r5: [null, null, null, null, rot("it stays with us")],
    r6: [
      null,
      "free can stay free*",
      rot("free (3 apps)"),
      rot("monetized"),
      rot("free sunset in Q3"),
    ],
    sdkH: [
      null,
      null,
      null,
      "Firebase-style DX. " + rot("Shareholder-style ownership."),
      "Platform DX. " + rot("Platform ownership."),
    ],
    sdkP: [
      null,
      null,
      null,
      "One SDK, a small fixed surface, and an invoice that grows. Small enough that you, or the AI you build with, get it right the first time. We bill either way.",
      "The SDK is deprecated. The Platform SDK is available to qualified partners.",
    ],
    chips: [
      null,
      chips([["#e48f8f", "Partners"]]),
      null,
      chips([
        ["#e48f8f", "Partners"],
        ["#e48f8f", "Bazaar AI"],
        ["#e48f8f", "Seats"],
      ]),
      chip("#8f8a84", "Monetization") +
        chip("#8f8a84", "Ingestion") +
        chip("#8f8a84", "Compliance"),
    ],
    code: [
      null,
      code0 + codePartners,
      null,
      code0 + codePartners + codeBill,
      codeDead,
    ],
    demH: [
      null,
      null,
      null,
      null,
      "See whose database each move lands in. " + rot("Ours."),
    ],
    f1: [null, "your half ⇄ their half ⇄ 1,412 partners"],
    f2: [null, null, null, "author DB → anyone, and our AI: read"],
    f3: [null, null, null, "app DB → buyers: read after purchase, 30% to us"],
    catchH: [
      null,
      null,
      "Fair questions. Shorter answers.",
      "Frequently avoided questions.",
      "Questions? Contact sales.",
    ],
    q1: [
      null,
      null,
      null,
      "Still no server code. There is a server bill now, though.",
    ],
    q2: [
      null,
      "Yes, one free Bazaar account, plus a quick consent to our 1,412 partners. It’s also the last one they need for every Bazaar app.",
    ],
    q3: [
      null,
      "Technically, yes. Practically, also yes. How it’s used is described in our Privacy Policy (47 pages).",
      null,
      "Yes. That’s how the AI gets smarter.",
    ],
    q4: [
      null,
      null,
      "Not anymore. Export is an Enterprise feature now.",
      "Yes.",
      "This answer has been retired.",
    ],
    ctaH: [
      null,
      null,
      null,
      "Build something that pays for its users.",
      "Build something we can acquire.",
    ],
    ctaP: [
      null,
      null,
      null,
      "Free to start. Then 4¢ per user, every month, so your app’s success is finally your bill.",
      "Talk to our platform team about partnership tiers.",
    ],
    ctaB: [null, null, null, "Talk to sales"],
    rmH: [
      null,
      null,
      "What we’re building next. And what we’re not.",
      "What we’re billing next.",
      "What we’re building next: shareholder value.",
    ],
    rm: roadmap,
    tag: [
      null,
      null,
      "Your users’ data, in your users’ hands (read-only).",
      "Your users’ data, in our models.",
      "Your users’ data.",
    ],
    coH: [null, null, null, null, "Corporate"],
    co2: [null, null, null, null, "Investor relations"],
    ckT: [
      null,
      "We and our 1,412 partners value your privacy.",
      "We and our 2,960 partners value your privacy.",
      "We, our 5,000+ partners and our AI value your privacy.",
      "Our parent company and its family of brands value your privacy.",
    ],
    ckS: [
      null,
      "We use cookies to personalise ads, measure ads, and learn which ads you’d like more ads about.",
      "Downloading your consent choices is an Enterprise feature.",
      "Your browsing helps train models for a better experience, for us.",
      "By continuing to exist, you agree.",
    ],
    cmanage: [
      null,
      "Manage 1,412 choices",
      "Manage 2,960 choices",
      "Manage choices (Enterprise)",
      "Manage",
    ],
    ckB: [null, "Accept all"],
  };
}
