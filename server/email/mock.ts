import { emailLogger } from "../logger.ts";
import type { EmailHandler } from "../types/config.ts";
import type {
  EmailProvider,
  SendEmailOptions,
  DomainVerificationResult,
} from "./types.ts";
import { createEmailHandler } from "./handler.ts";

const domains = new Map<string, DomainVerificationResult>();

export function createMockProvider(): EmailProvider {
  return {
    async sendEmail(opts: SendEmailOptions): Promise<void> {
      emailLogger.info(
        {
          to: opts.to,
          from: opts.from,
          subject: opts.subject,
          ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
        },
        "Send email",
      );
    },

    async createContact(
      _email: string,
      _name: string,
      _handle: string,
    ): Promise<void> {},

    async addDomain(domain: string): Promise<DomainVerificationResult> {
      const result: DomainVerificationResult = {
        providerDomainId: `mock-${domain}`,
        domain,
        verified: false,
        authenticated: false,
        dnsRecords: [
          {
            type: "TXT",
            name: `_verify.${domain}`,
            value: "mock-verification-value",
            status: false,
          },
        ],
      };
      domains.set(domain, result);
      return result;
    },

    async checkDomainVerification(
      domain: string,
    ): Promise<DomainVerificationResult> {
      const existing = domains.get(domain);
      if (!existing) {
        throw new Error(`Domain ${domain} not found`);
      }
      // In mock, mark as verified after first check
      existing.verified = true;
      existing.authenticated = true;
      existing.dnsRecords = existing.dnsRecords.map((r) => ({
        ...r,
        status: true,
      }));
      return existing;
    },

    async removeDomain(domain: string): Promise<void> {
      domains.delete(domain);
    },
  };
}

/** Senders of the mock, when the env names none */
export const mockEmailAddresses = {
  from: "bazaar@example.test",
  userFrom: "notifications@example.test",
};

/** Pre-built mock EmailHandler for tests */
export const mockEmail: EmailHandler = createEmailHandler(
  createMockProvider(),
  mockEmailAddresses,
);
