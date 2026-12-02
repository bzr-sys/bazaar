import { BrevoClient } from "@getbrevo/brevo";
import debug from "debug";
import { debugPrefix } from "../utils/names.ts";
import type {
  EmailProvider,
  SendEmailOptions,
  DomainVerificationResult,
  DnsRecord,
} from "./types.ts";

const debugEmail = debug(debugPrefix + "email");

interface BrevoProviderOptions {
  sandbox?: boolean;
}

interface BrevoDnsRecord {
  host_name: string;
  type: string;
  value: string;
  status: boolean;
}

function brevoRecordToDnsRecord(record: BrevoDnsRecord): DnsRecord {
  return {
    type: record.type,
    name: record.host_name,
    value: record.value,
    status: record.status,
  };
}

/** New domains get dkim1Record and dkim2Record instead of dkim_record. */
function brevoDnsRecords(records: {
  brevo_code?: BrevoDnsRecord | null;
  dkim_record?: BrevoDnsRecord | null;
  dkim1Record?: BrevoDnsRecord | null;
  dkim2Record?: BrevoDnsRecord | null;
  dmarc_record?: BrevoDnsRecord | null;
}): DnsRecord[] {
  return [
    records.brevo_code,
    records.dkim_record,
    records.dkim1Record,
    records.dkim2Record,
    records.dmarc_record,
  ]
    .filter((record) => record != null)
    .map(brevoRecordToDnsRecord);
}

export function createBrevoProvider(
  apiKey: string,
  opts?: BrevoProviderOptions,
): EmailProvider {
  const brevo = new BrevoClient({ apiKey });

  return {
    async sendEmail(emailOpts: SendEmailOptions): Promise<void> {
      try {
        await brevo.transactionalEmails.sendTransacEmail({
          to: emailOpts.to.map((t) => ({
            email: t.email,
            ...(t.name != null && t.name !== "" ? { name: t.name } : {}),
          })),
          sender: {
            email: emailOpts.from.email,
            ...(emailOpts.from.name != null && emailOpts.from.name !== ""
              ? { name: emailOpts.from.name }
              : {}),
          },
          subject: emailOpts.subject,
          ...(emailOpts.text != null ? { textContent: emailOpts.text } : {}),
          ...(emailOpts.html != null ? { htmlContent: emailOpts.html } : {}),
          ...(emailOpts.replyTo != null
            ? {
                replyTo: {
                  email: emailOpts.replyTo.email,
                  ...(emailOpts.replyTo.name != null &&
                  emailOpts.replyTo.name !== ""
                    ? { name: emailOpts.replyTo.name }
                    : {}),
                },
              }
            : {}),
          ...(emailOpts.attachments
            ? {
                attachment: emailOpts.attachments.map((a) => ({
                  name: a.filename,
                  content: a.content,
                })),
              }
            : {}),
          ...(opts?.sandbox === true
            ? { headers: { "X-Sib-Sandbox": "drop" } }
            : {}),
        });
      } catch (e) {
        debugEmail("Error sending email via Brevo:", e);
        throw e;
      }
    },

    async createContact(
      email: string,
      name: string,
      handle: string,
    ): Promise<void> {
      try {
        await brevo.contacts.createContact({
          email,
          attributes: {
            FIRSTNAME: name,
            LASTNAME: handle,
          },
          updateEnabled: true,
        });
      } catch (e) {
        debugEmail("Error creating contact via Brevo:", e);
        throw e;
      }
    },

    async addDomain(domain: string): Promise<DomainVerificationResult> {
      const result = await brevo.domains.createDomain({ name: domain });
      return {
        providerDomainId: String(result.id),
        domain: result.domain_name,
        verified: false,
        authenticated: false,
        dnsRecords: brevoDnsRecords(result.dns_records ?? {}),
      };
    },

    async checkDomainVerification(
      domain: string,
    ): Promise<DomainVerificationResult> {
      const result = await brevo.domains.getDomainConfiguration({
        domainName: domain,
      });
      return {
        providerDomainId: domain,
        domain: result.domain,
        verified: result.verified,
        authenticated: result.authenticated,
        dnsRecords: brevoDnsRecords(result.dns_records),
      };
    },

    async removeDomain(domain: string): Promise<void> {
      await brevo.domains.deleteDomain({ domainName: domain });
    },
  };
}
