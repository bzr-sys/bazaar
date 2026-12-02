export interface SendEmailOptions {
  to: { email: string; name?: string }[];
  from: { email: string; name?: string };
  replyTo?: { email: string; name?: string };
  subject: string;
  text?: string;
  html?: string;
  attachments?: { filename: string; content: string }[];
  icalEvent?: { method: string; content: string };
}

export interface DnsRecord {
  type: string;
  name: string;
  value: string;
  status: boolean;
}

export interface DomainVerificationResult {
  providerDomainId: string;
  domain: string;
  verified: boolean;
  authenticated: boolean;
  dnsRecords: DnsRecord[];
}

export interface EmailProvider {
  sendEmail(opts: SendEmailOptions): Promise<void>;
  createContact(email: string, name: string, handle: string): Promise<void>;
  addDomain(domain: string): Promise<DomainVerificationResult>;
  checkDomainVerification(domain: string): Promise<DomainVerificationResult>;
  removeDomain(domain: string): Promise<void>;
}
