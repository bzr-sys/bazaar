import Joi from "joi";

// No controller imports: `controllers/apps.ts` builds its schema from these at
// load, and `controllers/sites.ts` imports it back through `listings.ts`

/** DNS label of 3 to 63 characters, no `--` (punycode's `xn--`) */
export const siteSlugPattern = /^(?!.*--)[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** What `PUT /apps/:appId` takes for the app's site: a chosen slug, `spa` */
export const siteKeys = {
  slug: Joi.string().pattern(siteSlugPattern).messages({
    "string.pattern.base":
      "The slug must be 3 to 63 lowercase letters, digits and hyphens, not starting or ending with a hyphen, without --",
  }),
  spa: Joi.boolean(),
};
