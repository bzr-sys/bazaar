import type { EmailHandler } from "../types/config.ts";
import type { EmailProvider, SendEmailOptions } from "./types.ts";

/** Sender addresses, from the deployment's env */
export interface EmailAddresses {
  /** The instance's own emails: invites, notifications */
  from: string;
  /** Emails users send through the email API, Reply-To the user */
  userFrom: string;
}

export function createEmailHandler(
  provider: EmailProvider,
  { from, userFrom }: EmailAddresses,
): EmailHandler {
  return {
    userFrom,

    sendBzrEmail: async (toEmail: string, subject: string, message: string) => {
      await provider.sendEmail({
        to: [{ email: toEmail }],
        from: { name: "Bazaar", email: from },
        subject: "[Bazaar] " + subject,
        text: message,
      });
    },

    createContact: async (email: string, name: string, handle: string) => {
      await provider.createContact(email, name, handle);
    },

    sendUserEmail: async (opts: SendEmailOptions) => {
      await provider.sendEmail(opts);
    },

    addDomain: async (domain: string) => {
      return provider.addDomain(domain);
    },

    checkDomainVerification: async (domain: string) => {
      return provider.checkDomainVerification(domain);
    },

    removeDomain: async (domain: string) => {
      await provider.removeDomain(domain);
    },
  };
}
