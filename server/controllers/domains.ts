import Joi from "joi";
import { uuidv7 } from "uuidv7";
import { isAdmin } from "../utils/auth-checks.ts";
import {
  createRestHandler,
  sendResult,
  sendResultOr404,
} from "./handler-factory.ts";

const addDomainSchema = Joi.object({
  domain: Joi.string().hostname().required(),
});

/**
 * List all domains for an organization.
 */
export const listDomains = createRestHandler(
  {},
  async ({ userId, stores, req, res }) => {
    const orgId = req.params.orgId!;

    const org = sendResultOr404(
      res,
      await stores.orgs.getById(orgId),
      "Org does not exist",
    );
    if (org === null) return;

    if (!isAdmin(org, userId)) {
      res.status(403).json({ message: "Not an admin of this organization" });
      return;
    }

    const domains = sendResult(res, await stores.domains.of(orgId));
    if (domains === null) return;

    res.status(200).json(domains);
  },
);

/**
 * Add a domain for verification.
 */
export const addDomain = createRestHandler(
  { schema: addDomainSchema },
  async ({ value, userId, stores, email, req, res }) => {
    const orgId = req.params.orgId!;

    const org = sendResultOr404(
      res,
      await stores.orgs.getById(orgId),
      "Org does not exist",
    );
    if (org === null) return;

    if (!isAdmin(org, userId)) {
      res.status(403).json({ message: "Not an admin of this organization" });
      return;
    }

    // Check for duplicates
    const existingResult = await stores.domains.of(orgId, {
      filter: { domain: value.domain },
    });
    if (existingResult.success && existingResult.value.length > 0) {
      res.status(409).json({ message: "Domain already added" });
      return;
    }

    const verificationResult = await email.addDomain(value.domain);

    const domainRecord = {
      id: uuidv7(),
      orgId,
      domain: verificationResult.domain,
      providerDomainId: verificationResult.providerDomainId,
      verified: verificationResult.verified,
      authenticated: verificationResult.authenticated,
      dnsRecords: verificationResult.dnsRecords,
      createdAt: new Date().toISOString(),
    };

    const insertResult = await stores.domains.insert(domainRecord);
    if (!insertResult.success) {
      res.status(500).json({ message: insertResult.error.message });
      return;
    }

    res.status(201).json(domainRecord);
  },
);

/**
 * Check domain verification status (triggers a re-check with the provider).
 */
export const checkDomainStatus = createRestHandler(
  {},
  async ({ userId, stores, email, req, res }) => {
    const orgId = req.params.orgId!;
    const domainId = req.params.domainId!;

    const org = sendResultOr404(
      res,
      await stores.orgs.getById(orgId),
      "Org does not exist",
    );
    if (org === null) return;

    if (!isAdmin(org, userId)) {
      res.status(403).json({ message: "Not an admin of this organization" });
      return;
    }

    const domainResult = await stores.domains.getById(domainId);
    if (!domainResult.success || !domainResult.value) {
      res.status(404).json({ message: "Domain not found" });
      return;
    }
    const domainRecord = domainResult.value;
    if (domainRecord.orgId !== orgId) {
      res.status(404).json({ message: "Domain not found" });
      return;
    }

    const verificationResult = await email.checkDomainVerification(
      domainRecord.domain,
    );

    const updated = {
      id: domainId,
      orgId: domainRecord.orgId,
      verified: verificationResult.verified,
      authenticated: verificationResult.authenticated,
      dnsRecords: verificationResult.dnsRecords,
      ...(verificationResult.verified && domainRecord.verifiedAt == null
        ? { verifiedAt: new Date().toISOString() }
        : {}),
    };

    const updateResult = await stores.domains.update(updated);
    if (!updateResult.success) {
      res.status(500).json({ message: updateResult.error.message });
      return;
    }

    res.status(200).json({ ...domainRecord, ...updated });
  },
);

/**
 * Remove a domain.
 */
export const removeDomain = createRestHandler(
  {},
  async ({ userId, stores, email, req, res }) => {
    const orgId = req.params.orgId!;
    const domainId = req.params.domainId!;

    const org = sendResultOr404(
      res,
      await stores.orgs.getById(orgId),
      "Org does not exist",
    );
    if (org === null) return;

    if (!isAdmin(org, userId)) {
      res.status(403).json({ message: "Not an admin of this organization" });
      return;
    }

    const domainResult = await stores.domains.getById(domainId);
    if (!domainResult.success || !domainResult.value) {
      res.status(404).json({ message: "Domain not found" });
      return;
    }
    const domainRecord = domainResult.value;
    if (domainRecord.orgId !== orgId) {
      res.status(404).json({ message: "Domain not found" });
      return;
    }

    await email.removeDomain(domainRecord.domain);

    const deleteResult = await stores.domains.delete(domainRecord);
    if (!deleteResult.success) {
      res.status(500).json({ message: deleteResult.error.message });
      return;
    }

    res.status(204).send();
  },
);
