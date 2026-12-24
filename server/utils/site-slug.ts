import Joi from "joi";
import { speaksForUs } from "./slug-base.ts";

// No controller imports: `controllers/apps.ts` builds its schema from these at
// load, and `controllers/sites.ts` imports it back through `listings.ts`

/** DNS label of 3 to 30 characters, no `--` (punycode's `xn--`) */
export const siteSlugPattern = /^(?!.*--)[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

/** What `PUT /apps/:appId` takes for the app's site: a chosen slug, `spa` */
export const siteKeys = {
  slug: Joi.string()
    .pattern(siteSlugPattern)
    .custom((value: string, helpers) =>
      speaksForUs(value) ? helpers.error("slug.reserved") : value,
    )
    .messages({
      "string.pattern.base":
        "The slug must be 3 to 30 lowercase letters, digits and hyphens, not starting or ending with a hyphen, without --",
      "slug.reserved": "This slug is reserved",
    }),
  spa: Joi.boolean(),
};
