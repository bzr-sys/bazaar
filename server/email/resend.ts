import { Resend } from "resend";
import debug from "debug";
import { debugPrefix } from "../utils/names.ts";
import type {
  EmailProvider,
  SendEmailOptions,
  DomainVerificationResult,
  DnsRecord,
} from "./types.ts";

const debugEmail = debug(debugPrefix + "email");

export function createResendProvider(apiKey: string): EmailProvider {
  const resend = new Resend(apiKey);

  return {
    async sendEmail(opts: SendEmailOptions): Promise<void> {
      const fromStr =
        opts.from.name != null && opts.from.name !== ""
          ? `${opts.from.name} <${opts.from.email}>`
          : opts.from.email;

      let replyTo: string | undefined;
      if (opts.replyTo != null) {
        replyTo =
          opts.replyTo.name != null && opts.replyTo.name !== ""
            ? `${opts.replyTo.name} <${opts.replyTo.email}>`
            : opts.replyTo.email;
      }

      const { error } = await resend.emails.send({
        from: fromStr,
        to: opts.to.map((t) =>
          t.name != null && t.name !== "" ? `${t.name} <${t.email}>` : t.email,
        ),
        subject: opts.subject,
        // At least one of text/html is required by Resend
        text: opts.text ?? "",
        ...(opts.html != null ? { html: opts.html } : {}),
        ...(replyTo != null ? { replyTo } : {}),
        ...(opts.attachments != null
          ? {
              attachments: opts.attachments.map((a) => ({
                filename: a.filename,
                content: a.content,
              })),
            }
          : {}),
      });
      if (error != null) {
        debugEmail("Error sending email via Resend:", error);
        throw new Error(error.message);
      }
    },

    async createContact(
      email: string,
      name: string,
      _handle: string,
    ): Promise<void> {
      const audienceId = process.env.RESEND_AUDIENCE_ID;
      if (audienceId == null || audienceId === "") {
        debugEmail(
          "RESEND_AUDIENCE_ID not set, skipping contact creation for",
          email,
        );
        return;
      }
      const { error } = await resend.contacts.create({
        audienceId,
        email,
        firstName: name,
      });
      if (error != null) {
        debugEmail("Error creating contact via Resend:", error);
        throw new Error(error.message);
      }
    },

    async addDomain(domain: string): Promise<DomainVerificationResult> {
      const { data, error } = await resend.domains.create({ name: domain });
      if (error != null || data == null) {
        throw new Error(error?.message ?? "Failed to add domain");
      }
      const dnsRecords: DnsRecord[] = (data.records ?? []).map((r) => ({
        type: r.type ?? "",
        name: r.name ?? "",
        value: r.value ?? "",
        status: r.status === "verified",
      }));
      return {
        providerDomainId: data.id,
        domain: data.name,
        verified: data.status === "verified",
        authenticated: data.status === "verified",
        dnsRecords,
      };
    },

    async checkDomainVerification(
      domain: string,
    ): Promise<DomainVerificationResult> {
      const { data: domains, error: listError } = await resend.domains.list();
      if (listError != null || domains == null) {
        throw new Error(listError?.message ?? "Failed to list domains");
      }
      const domainEntry = domains.data?.find((d) => d.name === domain);
      if (domainEntry == null) {
        throw new Error(`Domain ${domain} not found in Resend`);
      }

      // Trigger verification
      await resend.domains.verify(domainEntry.id);

      // Get updated status
      const { data, error } = await resend.domains.get(domainEntry.id);
      if (error != null || data == null) {
        throw new Error(error?.message ?? "Failed to get domain");
      }
      const dnsRecords: DnsRecord[] = (data.records ?? []).map((r) => ({
        type: r.type ?? "",
        name: r.name ?? "",
        value: r.value ?? "",
        status: r.status === "verified",
      }));
      return {
        providerDomainId: data.id,
        domain: data.name,
        verified: data.status === "verified",
        authenticated: data.status === "verified",
        dnsRecords,
      };
    },

    async removeDomain(domain: string): Promise<void> {
      const { data: domains, error: listError } = await resend.domains.list();
      if (listError != null || domains == null) {
        throw new Error(listError?.message ?? "Failed to list domains");
      }
      const domainEntry = domains.data?.find((d) => d.name === domain);
      if (domainEntry == null) {
        debugEmail("Domain %s not found in Resend, nothing to remove", domain);
        return;
      }
      const { error } = await resend.domains.remove(domainEntry.id);
      if (error != null) {
        throw new Error(error.message);
      }
    },
  };
}
