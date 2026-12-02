---
layout: ../layouts/LegalLayout.astro
title: Data Processing Addendum
lastRevised: November 30, 2026
summary:
  - "Applies when you keep other people's personal data in a database or files you own, such as your app's or your org's database."
  - "You decide what the data is for. We store and process it only to run the Service for you."
  - "We keep it secure, tell you about breaches without undue delay, and help you answer your users' requests."
  - "Part of our Terms of Use. Nothing to sign."
---

This Data Processing Addendum (the "DPA") forms part of the [Terms of Use](/terms) between you ("Customer") and Bazaar, as defined there. It applies whenever Bazaar processes Customer Personal Data. Capitalized terms not defined here have the meaning given in the Terms or in the GDPR.

## 1. Definitions

1.1. "Customer Personal Data" means personal data in databases and files that Customer owns through the Service, or that belong to a team or org Customer administers, including an Application's own database. It does not include data that users keep in their own accounts, or account, sign-in and billing information, for which Bazaar is the controller (Terms, Section 3.4).

1.2. "Data Protection Law" means the laws that apply to the processing of Customer Personal Data, including the EU General Data Protection Regulation (the "GDPR"), the UK GDPR, the Swiss Federal Act on Data Protection (the "FADP"), and US state privacy laws.

1.3. "Subprocessor" means a company Bazaar engages to process Customer Personal Data.

## 2. Roles and Instructions

2.1. Customer is the controller of Customer Personal Data, and Bazaar is its processor. Where Customer itself processes the data for someone else, Bazaar is Customer's subprocessor.

2.2. Bazaar processes Customer Personal Data only on Customer's documented instructions. The Terms, Customer's use and configuration of the Service (including its permissions and API calls), and this DPA are those instructions. Bazaar may also process the data where the law requires it; it will tell Customer first unless the law forbids that.

2.3. Bazaar will tell Customer if it believes an instruction breaks Data Protection Law.

2.4. Customer is responsible for having a lawful basis for the processing, for the notices it gives its users, and for the accuracy of Customer Personal Data.

2.5. Annex 1 describes the processing.

## 3. Bazaar's Obligations

3.1. **Confidentiality.** Bazaar makes sure that the people it authorizes to process Customer Personal Data are bound to confidentiality.

3.2. **Security.** Bazaar takes the technical and organizational measures described in Annex 2, and may update them as long as the overall level of protection does not drop.

3.3. **Requests from individuals.** Bazaar gives Customer tools in the Service to access, export, correct and delete Customer Personal Data. Where those are not enough, Bazaar helps Customer answer requests from individuals exercising their rights. If Bazaar receives such a request directly, it refers the individual to Customer.

3.4. **Other help.** Taking into account the information available to it, Bazaar helps Customer with data protection impact assessments and consultations with supervisory authorities where Data Protection Law requires them.

## 4. Subprocessors

4.1. Customer authorizes Bazaar to use the Subprocessors listed in the "Service providers" table of the [privacy policy](/privacy#who-can-see-your-data), and Bazaar's affiliates named in the Terms.

4.2. Bazaar gives Customer at least thirty (30) days' notice by email before adding or replacing a Subprocessor. Customer may object on reasonable data protection grounds within that time. If the parties can't resolve the objection, Customer may stop using the affected part of the Service and terminate the Terms, and Bazaar will refund prepaid fees for the remaining period.

4.3. Bazaar binds each Subprocessor to data protection obligations no less protective than this DPA and remains responsible for its Subprocessors.

## 5. Personal Data Breaches

5.1. Bazaar notifies Customer without undue delay, and where possible within forty-eight (48) hours, after becoming aware of a personal data breach affecting Customer Personal Data.

5.2. The notice describes, as far as known, the nature of the breach, the data and individuals affected, the likely consequences, and the measures taken or proposed. Bazaar adds information as it becomes available and takes reasonable steps to contain the breach.

5.3. Notifying a breach is not an admission of fault.

## 6. International Transfers

6.1. Customer Personal Data, including files and backups, is stored in the data region of the account that owns it (US or EU), as the privacy policy describes. Other Subprocessors may process it in other countries, as listed there.

6.2. Where Bazaar transfers Customer Personal Data from the European Economic Area, the UK or Switzerland to a country without an adequacy decision, the transfer is made under the EU-US Data Privacy Framework (and its UK and Swiss extensions) where the recipient is certified, or otherwise under the Standard Contractual Clauses adopted by the European Commission in Decision 2021/914 (Module 2 where Customer is a controller, Module 3 where Customer is a processor), which are incorporated by reference. For those clauses: clause 7 (docking) applies; clause 9 option 2 applies with the notice in Section 4.2; clause 11 optional language does not apply; clauses 17 and 18 refer to the law and courts of Ireland; the annexes are completed by Annex 1, Annex 2 and Section 4 of this DPA.

6.3. For transfers from the UK, the UK International Data Transfer Addendum to those clauses applies. For transfers from Switzerland, references to the GDPR are read as references to the FADP, the Swiss Federal Data Protection and Information Commissioner is the competent supervisory authority, and Swiss individuals may bring claims in Switzerland.

## 7. Deletion and Return

7.1. Customer can export and delete Customer Personal Data in the Service at any time.

7.2. When the Terms end, Bazaar deletes Customer Personal Data within thirty (30) days after the export period in Section 9.3 of the Terms, unless the law requires Bazaar to keep it. Copies in backups are deleted when those backups expire, as the privacy policy describes.

## 8. Audits

8.1. Bazaar makes available to Customer the information needed to show compliance with this DPA, on request to [privacy@bzr.dev](mailto:privacy@bzr.dev).

8.2. If that information is not enough, or a supervisory authority requires it, Customer may audit Bazaar's compliance, at most once a year, with at least thirty (30) days' notice, during business hours, at Customer's cost, and under confidentiality. The parties agree on the scope in advance.

## 9. General

9.1. If this DPA conflicts with the Terms, this DPA governs as far as the processing of Customer Personal Data is concerned. If the Standard Contractual Clauses conflict with this DPA, the clauses govern.

9.2. Each party's liability under this DPA is subject to Section 11 of the Terms, except where Data Protection Law or the Standard Contractual Clauses do not allow it to be limited.

9.3. This DPA lasts as long as Bazaar processes Customer Personal Data.

## Annex 1: Details of Processing

| | |
| --- | --- |
| **Subject matter** | Storing and serving data for Customer's Applications, teams and orgs through the Service |
| **Duration** | For as long as Customer uses the Service, then as in Section 7 |
| **Nature and purpose** | Storage, retrieval, querying, real-time updates, file storage, backups, and transmission to the people and Applications Customer grants access, as needed to provide the Service |
| **Categories of individuals** | Customer's users, team and org members, and other people whose data Customer chooses to store |
| **Categories of personal data** | Whatever Customer chooses to store, typically names, handles, email addresses, content users create, and records of their activity in Customer's Application |
| **Sensitive data** | None intended. Customer decides whether to store special categories of data and is responsible for the safeguards they need |
| **Frequency** | Continuous |

## Annex 2: Security Measures

- **Encryption in transit.** All connections to the Service use TLS.
- **Encryption at rest.** Files and backups are stored with Cloudflare R2, which encrypts them at rest.
- **Access control in the Service.** The server checks permissions on every request: nobody can read or change a team's or org's database without a grant, owners included. Grants are visible and revocable in the dashboard.
- **Separation.** Each data region has its own servers and databases. Each Application's database is separate from others.
- **Access by Bazaar staff.** Only a small number of authorized staff can reach production systems, with personal SSH keys. They access Customer Personal Data only to run, support or secure the Service.
- **Sign-in.** Users sign in through WorkOS. Bazaar stores no passwords. Applications get access only through OAuth tokens the user grants.
- **Logging and monitoring.** Bazaar keeps server logs and audit logs as the privacy policy describes and monitors its systems with alerts on errors.
- **Backups.** Databases are backed up daily, and backups are kept for 30 days in the same data region (for the EU region, in Cloudflare's EU jurisdiction).
- **Abuse protection.** Rate limits per user and Application.
- **Vendor review.** Subprocessors are bound as described in Section 4.

## Annex 3: Subprocessors

See the "Service providers" table in the [privacy policy](/privacy#who-can-see-your-data).
