import { createBrevoProvider } from "../email/brevo.ts";

const domains = vi.hoisted(() => ({
  createDomain: vi.fn(),
  getDomainConfiguration: vi.fn(),
}));

vi.mock("@getbrevo/brevo", () => ({
  BrevoClient: class {
    domains = domains;
  },
}));

// As Brevo answers for a new domain
const dkim1Record = {
  type: "CNAME",
  value: "b1.example-com.dkim.brevo.com",
  host_name: "brevo1._domainkey",
  status: false,
};
const dkim2Record = {
  type: "CNAME",
  value: "b2.example-com.dkim.brevo.com",
  host_name: "brevo2._domainkey",
  status: false,
};
const brevo_code = {
  type: "TXT",
  value: "brevo-code:abc",
  host_name: "example",
  status: false,
};
const dmarc_record = {
  type: "TXT",
  value: "v=DMARC1; p=none",
  host_name: "_dmarc.example",
  status: true,
};

const shown = [brevo_code, dkim1Record, dkim2Record, dmarc_record].map((r) => ({
  type: r.type,
  name: r.host_name,
  value: r.value,
  status: r.status,
}));

describe("Brevo domains", () => {
  const provider = createBrevoProvider("key");

  it("adding a domain shows both DKIM records", async () => {
    domains.createDomain.mockResolvedValue({
      id: 1,
      domain_name: "example.com",
      dns_records: { brevo_code, dkim1Record, dkim2Record, dmarc_record },
    });
    const added = await provider.addDomain("example.com");
    expect(added.dnsRecords).toEqual(shown);
  });

  it("checking a domain copes with dkim_record: null", async () => {
    domains.getDomainConfiguration.mockResolvedValue({
      domain: "example.com",
      verified: false,
      authenticated: false,
      dns_records: {
        dkim_record: null,
        dkim1Record,
        dkim2Record,
        brevo_code,
        dmarc_record,
      },
    });
    const checked = await provider.checkDomainVerification("example.com");
    expect(checked.dnsRecords).toEqual(shown);
  });

  it("a domain with the old dkim_record keeps it", async () => {
    const dkim_record = {
      ...dkim1Record,
      type: "TXT",
      host_name: "mail._domainkey",
    };
    domains.getDomainConfiguration.mockResolvedValue({
      domain: "example.com",
      verified: true,
      authenticated: true,
      dns_records: { brevo_code, dkim_record, dmarc_record },
    });
    const checked = await provider.checkDomainVerification("example.com");
    expect(checked.dnsRecords.map((r) => r.name)).toEqual([
      "example",
      "mail._domainkey",
      "_dmarc.example",
    ]);
  });
});
