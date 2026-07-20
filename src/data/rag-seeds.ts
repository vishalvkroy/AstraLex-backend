/**
 * Platform knowledge base — template structures + statute references.
 * These are embedded once and stored in rag_chunks for retrieval-augmented drafting.
 *
 * Chunking strategy: clause/section level (per spec), not fixed token windows.
 * Each chunk = one coherent retrievable unit (template desc, statute section, clause type).
 */

export type RagChunk = {
  id: string;
  chunkType: "template" | "statute" | "clause" | "court_format";
  docType: string | null;
  title: string;
  content: string;
  language: "hi" | "en" | "both";
};

// ── Template structural guides ──────────────────────────────────────────────
// Written as plain English for maximum cross-lingual retrievability.
// The AI uses these to understand structure; the typist provides the Hindi text.

export const TEMPLATE_CHUNKS: RagChunk[] = [
  {
    id: "tpl-anticipatory-bail",
    chunkType: "template",
    docType: "anticipatory_bail",
    title: "Anticipatory Bail Application — BNSS Section 482 (अग्रिम जमानत आवेदन)",
    language: "both",
    content: `Anticipatory Bail Application filed under Section 482 of the Bharatiya Nagarik Suraksha Sanhita (BNSS), 2023.

DOCUMENT STRUCTURE:
1. Court header: "न्यायालय में," / "In," — court name centered — case number bold+underline
2. Police station case reference: PS name, FIR number, sections charged
3. Party layout: Petitioner/Applicant vs State of Bihar (Opposite Party)
4. Right-column opener: "Application for Anticipatory Bail under BNSS Section 482"
5. Numbered "That" paragraphs (factual basis):
   - FIR registration on complainant's written application
   - No other bail pending before this court or High Court Patna
   - No prior criminal history of applicant
   - Brief facts of the case
   - No actual involvement; apprehension of arrest exists
6. Grounds section (आधारः–) — numbered grounds:
   - Applicant is completely innocent (सर्वथा निर्दोष)
   - Denies all allegations in the FIR
   - Poor family, earns by labour to support family
   - Falsely implicated (झूठा फँसाया गया है)
   - No prior criminal record
   - Law-abiding citizen
   - Will comply with all conditions under BNSS 482(2)
   - Has permanent home and family; ready to furnish surety of any amount
7. Prayer: Release on bail/surety bond of any amount
8. Closing + advocate signature + bar address
9. Supporting Affidavit (शपथ-पत्र) before Oath Commissioner

KEY LEGAL PROVISIONS:
- BNSS Section 482: Anticipatory bail (replaces CrPC 438)
- BNSS Section 482(2): Conditions court may impose
- Accused need not be present; direction can be given before arrest

VARIABLES: court, caseType, caseNumber, petitioner, section, ps (police station), psCase (FIR no.), district, advocate, barAddress, date`,
  },
  {
    id: "tpl-regular-bail",
    chunkType: "template",
    docType: "regular_bail",
    title: "Regular Bail Application — BNSS Section 483 (नियमित जमानत आवेदन)",
    language: "both",
    content: `Regular Bail Application filed under Section 483 of the Bharatiya Nagarik Suraksha Sanhita (BNSS), 2023. Filed when accused is already in judicial custody.

DOCUMENT STRUCTURE:
1. Court header + case reference + FIR/PS reference + sections charged
2. Applicant (accused in custody) vs State of Bihar
3. Right-column opener under BNSS 483
4. Numbered "That" paragraphs:
   - FIR registered on complainant's application
   - Accused in judicial custody since [date] in PS case [number]
   - No other bail application pending in this court or High Court Patna
   - No prior criminal history
   - Brief facts of the FIR
   - Investigation complete; custody no longer necessary
5. Grounds (आधारः–):
   - Innocent; no offence committed
   - Denies all FIR allegations
   - Poor background; earns livelihood
   - Falsely implicated
   - No criminal antecedents
   - Will comply with all court conditions; ready to furnish surety
6. Prayer: Release on bail on any surety amount
7. Closing + advocate signature

KEY LEGAL PROVISIONS:
- BNSS Section 483: Bail in non-bailable offences (replaces CrPC 439)
- Accused must be in custody to file this application
- Court considers: nature of accusation, severity of punishment, prima facie case, risk of flight, risk of tampering with evidence

VARIABLES: court, caseType, caseNumber, petitioner, section, ps, psCase, district, advocate, barAddress, date`,
  },
  {
    id: "tpl-surrender-bail",
    chunkType: "template",
    docType: "surrender_bail",
    title: "Surrender cum Bail Application (आत्मसमर्पण सह जमानत)",
    language: "both",
    content: `Filed when accused has obtained bail from High Court Patna and now surrenders before the lower court to execute the bail bond.

DOCUMENT STRUCTURE:
1. Standard criminal heading — State vs Accused
2. Numbered "That" paragraphs:
   - Accused falsely implicated
   - High Court Patna granted bail on [date] in Cri. Misc. No. [number]
   - No prior criminal history
   - Will comply with all conditions of BNSS 482(2)
   - Will cooperate in trial, appear as required, not abscond, not tamper with evidence
3. Prayer: Permission to surrender and execute bail bond
4. Closing + advocate signature

PURPOSE: Formal surrender to satisfy High Court bail conditions; execution of surety bond before lower court.

VARIABLES: court, caseType, caseNumber, petitioner, section, ps, advocate, barAddress, date`,
  },
  {
    id: "tpl-complaint",
    chunkType: "template",
    docType: "complaint",
    title: "Complaint Petition (परिवाद पत्र)",
    language: "both",
    content: `Private complaint filed before a Magistrate / Court under CrPC / BNSS when police refuses to register FIR or the offence is cognizable from a private party.

DOCUMENT STRUCTURE:
1. Court header — Complainant vs Accused
2. Numbered "That" paragraphs:
   - Complainant is a respectable citizen; complaint is based on true facts
   - Accused committed offence punishable under [sections] on [date]
   - Incident occurred within jurisdiction of this court
   - Witnesses are present; list attached
3. Prayer: Take cognizance and initiate legal proceedings against accused
4. Closing + complainant / advocate signature

KEY LEGAL PROVISIONS:
- BNSS Section 223: Examination of complainant
- Magistrate may take cognizance on complaint directly
- Applicable when police inaction or private non-cognizable offence

VARIABLES: court, caseType, caseNumber, petitioner, respondent, section, advocate, barAddress, date`,
  },
  {
    id: "tpl-vakalatnama",
    chunkType: "template",
    docType: "vakalatnama",
    title: "Vakalatnama — Appointment of Advocate (वकालतनामा)",
    language: "both",
    content: `Formal document authorising an advocate to appear, plead, argue, and take all necessary legal steps on behalf of the client.

DOCUMENT STRUCTURE:
1. Court + case number
2. Party names (Petitioner/Plaintiff vs Respondent/Defendant)
3. Body: "I/We appoint [Advocate Name] to appear on my/our behalf, argue, and do all acts..."
4. Signatures: Client signature + Advocate acceptance signature

NOTES:
- Required in every case before advocate can formally appear
- Must be filed along with or before the first pleading
- One vakalatnama per case; amendment vakalatnama if advocate changes

VARIABLES: court, caseType, caseNumber, petitioner, respondent, advocate`,
  },
  {
    id: "tpl-plaint",
    chunkType: "template",
    docType: "plaint",
    title: "Plaint — Civil Suit (वादपत्र / Plaint)",
    language: "both",
    content: `Original pleading initiating a civil suit, filed under Order VII CPC (Code of Civil Procedure).

DOCUMENT STRUCTURE:
1. Civil court header — Plaintiff vs Defendant
2. Numbered "That" paragraphs:
   - Plaintiff is permanent resident and legal owner/possessor of disputed property
   - Defendant interfered with plaintiff's rights, creating cause of action
   - Cause of action arose on [date] in [district] — within court's jurisdiction
   - Suit is properly valued; court fee paid as per law
3. Schedule of Property (संपत्ति की अनुसूची):
   - District, P.S., Tauji No., Khata No., Plot No., Area, Boundaries (N/S/E/W)
4. Prayer: Decree in favour of plaintiff against defendant for the relief sought, with costs
5. Closing + plaintiff / advocate signature
6. Verification: Contents true to plaintiff's knowledge and belief; verified on [date]

KEY LEGAL PROVISIONS:
- Order VII CPC: Contents of plaint (cause of action, jurisdiction, valuation)
- Order VII Rule 11: Rejection of plaint (non-disclosure of cause of action, etc.)
- Limitation Act: Suit must be filed within limitation period for the cause of action

VARIABLES: court, caseType, caseNumber, petitioner (plaintiff), respondent (defendant), section, advocate, barAddress, district, date`,
  },
  {
    id: "tpl-written-statement",
    chunkType: "template",
    docType: "written_statement",
    title: "Written Statement (प्रतिवादपत्र)",
    language: "both",
    content: `Defence pleading filed by defendant under Order VIII CPC in response to the plaint.

DOCUMENT STRUCTURE:
1. Civil court header — Plaintiff vs Defendant
2. Right-column: "Humble Written Statement on behalf of Defendant [Name]"
3. Numbered "That" paragraphs:
   - Plaint contents are false, fabricated, and illegal; everything not specifically admitted is denied
   - Suit is not maintainable in present form; plaintiff has no cause of action
   - Suit is barred by limitation and principles of estoppel
   - Specific denial of Para [X] of the plaint
   - Defendant has continuous, peaceful, and uninterrupted possession of disputed property
4. Prayer: Dismiss plaintiff's suit with costs
5. Closing + defendant / advocate signature
6. Verification

KEY LEGAL PROVISIONS:
- Order VIII CPC: Written statement — must be filed within 30 days (extendable to 90)
- Order VIII Rule 3: Denial must be specific; general denial not sufficient
- Order VIII Rule 6: Counterclaim may be incorporated
- Defendant must plead all defences in written statement or they may be waived

VARIABLES: court, caseType, caseNumber, petitioner (defendant), respondent (plaintiff), advocate, barAddress, district, date`,
  },
  {
    id: "tpl-title-suit-ws",
    chunkType: "template",
    docType: "written_statement",
    title: "Comprehensive Written Statement — Title Suit (प्रतिवादपत्र स्वत्व वाद)",
    language: "both",
    content: `Detailed written statement in title/ownership suits — includes preliminary objections, merits response, and affidavit.

STRUCTURE includes:
1. Preliminary objections (प्रारंभिक आपत्तियाँ):
   - Suit not maintainable
   - No cause of action
   - Barred by limitation
   - Plaintiff not the owner
   - Suit undervalued (court fee)
2. On merits: detailed para-wise response to plaint
3. Property schedule with defendant's claim
4. Supporting affidavit by defendant

VARIABLES: court, caseType, caseNumber, petitioner (defendant), respondent (plaintiff), advocate, barAddress, district, date`,
  },
  {
    id: "tpl-injunction",
    chunkType: "template",
    docType: "injunction",
    title: "Temporary Injunction Application (अस्थायी निषेधाज्ञा आवेदन)",
    language: "both",
    content: `Application under Order XXXIX Rules 1 & 2 CPC for temporary injunction to restrain defendant from creating third-party rights or alienating disputed property during pendency of suit.

THREE CONDITIONS REQUIRED (must be pleaded):
1. Prima facie case in plaintiff's favour
2. Balance of convenience in plaintiff's favour
3. Irreparable loss/injury if injunction not granted

STRUCTURE:
1. Civil court heading in main suit
2. Application for temporary injunction
3. Grounds — addressing all three conditions
4. Prayer: Restrain defendant from [specific act] until disposal of suit
5. Supporting affidavit

KEY PROVISIONS:
- Order XXXIX Rule 1 & 2 CPC: Temporary injunction
- Requires strong prima facie case; courts apply three-pronged test
- Ex parte injunction available in urgency (Order XXXIX Rule 3)

VARIABLES: court, caseType, caseNumber, petitioner, respondent, advocate, barAddress, date`,
  },
  {
    id: "tpl-affidavit",
    chunkType: "template",
    docType: "affidavit",
    title: "Affidavit / Sworn Statement (शपथ-पत्र)",
    language: "both",
    content: `Sworn affidavit deposed before Oath Commissioner (शपथ आयुक्त) at the Civil Court. Used to support bail applications, civil suits, and other proceedings.

STRUCTURE:
1. Court / case reference heading
2. "Before: Oath Commissioner, Civil Court, [District]"
3. Right-column heading: "Affidavit" / "शपथ-पत्र"
4. Deponent identification: "I, [Name], do hereby solemnly affirm and state as follows:"
5. Body paragraphs (numbered):
   - Para 1: Deponent is the case pursuer / knows the applicants well
   - Para 2: Contents of bail application Para 1-5 are true to personal knowledge; read and understood
6. Left column: Verification — "Deponent has signed before me"
7. Right column: Re-affirmation oath — "I again solemnly affirm that Paras 1-2 of this affidavit are true"
8. Deponent + Advocate signatures

NOTE: Must be filed with bail applications under BNSS to support factual averments.

VARIABLES: court, caseType, caseNumber, petitioner, district, advocate`,
  },
  {
    id: "tpl-fir-copy-application",
    chunkType: "template",
    docType: "fir_copy_application",
    title: "Application for FIR Copy (प्रथम सूचना रिपोर्ट की प्रतिलिपि हेतु आवेदन)",
    language: "both",
    content: `Application to the court or police station requesting a certified copy of the First Information Report (FIR).

STRUCTURE:
1. Court / Police Station header
2. Applicant: accused / accused's relative / advocate
3. That paragraphs:
   - FIR No. [X]/[Year] registered at PS [Name] under sections [Y]
   - Applicant is the accused / relative of accused
   - Copy required for legal defence preparation
4. Prayer: Direct concerned SHO / court to supply certified copy of FIR

LEGAL BASIS:
- Accused has statutory right to FIR copy (BNSS Section 173 / earlier CrPC 207)
- Must be supplied free of cost to accused before first hearing

VARIABLES: court, caseNumber, petitioner, section, ps, psCase, advocate`,
  },
  {
    id: "tpl-revision-petition",
    chunkType: "template",
    docType: "revision",
    title: "Revision Petition (पुनरीक्षण आवेदन)",
    language: "both",
    content: `Revision petition filed before Sessions Court or High Court against an order passed by a Magistrate / lower court.

STRUCTURE:
1. Court header (Sessions / High Court)
2. Party: Revision Petitioner vs Opposite Party / State
3. Reference to impugned order: court, date, order number
4. Grounds of revision:
   - Jurisdiction error
   - Error apparent on face of record
   - Procedural illegality
   - Misreading of evidence
5. Prayer: Set aside / modify the impugned order
6. Advocate signature

KEY PROVISIONS:
- BNSS Section 442: Power of revision (Sessions Court)
- BNSS Section 443: Conditions for revision
- No revision against interlocutory orders (generally)
- No second revision to High Court if Sessions Court has already revised

VARIABLES: court, caseType, caseNumber, petitioner, respondent, section, lowerCourt, advocate, barAddress, date`,
  },
  {
    id: "tpl-execution-petition",
    chunkType: "template",
    docType: "execution",
    title: "Execution Petition (डिक्री की तामील हेतु आवेदन)",
    language: "both",
    content: `Filed by decree-holder to execute a civil court decree against the judgement-debtor.

STRUCTURE:
1. Execution court header (same court or transferee court)
2. Decree-holder vs Judgement-debtor
3. That paragraphs:
   - Decree passed on [date] in suit no. [X] for [amount / relief]
   - Decree has become final / not stayed
   - Judgement-debtor has not satisfied the decree despite demand
4. Prayer: Issue warrant of attachment / arrest / delivery of property as per decree
5. Schedule: Description of property to be attached / amount due

KEY PROVISIONS:
- Order XXI CPC: Execution of decrees
- Limitation: 12 years from date of decree (Article 136 Limitation Act)
- Execution can be by attachment, arrest, receiver, or delivery

VARIABLES: court, caseType, caseNumber, petitioner (decree-holder), respondent (judgement-debtor), district, advocate, date`,
  },
  {
    id: "tpl-maintenance-application",
    chunkType: "template",
    docType: "maintenance",
    title: "Maintenance Application — BNSS Section 144 (भरण-पोषण आवेदन)",
    language: "both",
    content: `Application for maintenance filed by wife / children / parents before Magistrate under BNSS Section 144 (replaces CrPC Section 125).

STRUCTURE:
1. Family Court / JMFC court header
2. Applicant (wife / child) vs Respondent (husband / father)
3. That paragraphs:
   - Relationship between parties
   - Respondent has sufficient means
   - Applicant has no independent income / unable to maintain herself/himself
   - Respondent neglected / refused to maintain
4. Prayer: Direct respondent to pay Rs. [X] per month as maintenance
5. Supporting affidavit

KEY PROVISIONS:
- BNSS Section 144: Maintenance of wives, children, parents (replaces CrPC 125)
- Interim maintenance available pending final order
- Applicant must prove (a) relationship, (b) respondent's means, (c) inability of applicant

VARIABLES: court, caseType, caseNumber, petitioner, respondent, advocate, date`,
  },
];

// ── Statute reference chunks ────────────────────────────────────────────────

export const STATUTE_CHUNKS: RagChunk[] = [
  {
    id: "stat-bnss-482",
    chunkType: "statute",
    docType: null,
    title: "BNSS Section 482 — Anticipatory Bail (अग्रिम जमानत)",
    language: "both",
    content: `Section 482, Bharatiya Nagarik Suraksha Sanhita (BNSS), 2023.
[Replaces CrPC Section 438, effective July 1, 2024]

PROVISION: When any person has reason to believe he may be arrested on accusation of a non-bailable offence, he may apply to the Sessions Court or High Court for a direction that in the event of such arrest, he shall be released on bail.

CONDITIONS the court may impose [Section 482(2)]:
(i) Available for interrogation by police officer when required
(ii) Not to leave India without prior permission of the court
(iii) Surrender passport to the designated court
(iv) Not to tamper with evidence or influence witnesses

KEY PRINCIPLES:
- Accused need not be arrested; direction is for future arrest
- Application maintainable even if no FIR registered yet
- Court considers: nature of accusation, past conduct, likelihood of fleeing, nature of evidence
- High Court can grant anticipatory bail even after Sessions Court refuses
- Effect: upon arrest, police must release on bail per court's direction`,
  },
  {
    id: "stat-bnss-483",
    chunkType: "statute",
    docType: null,
    title: "BNSS Section 483 — Bail in Non-Bailable Offences (नियमित जमानत)",
    language: "both",
    content: `Section 483, Bharatiya Nagarik Suraksha Sanhita (BNSS), 2023.
[Replaces CrPC Section 439]

PROVISION: The Sessions Court or High Court may direct that any person accused of a non-bailable offence and in custody be released on bail, or reduce bail quantum.

APPLICABILITY:
- Accused must be in judicial custody (jail / police custody)
- Lower courts (Magistrate) have limited bail powers for non-bailable offences
- Sessions Court has concurrent jurisdiction with High Court

FACTORS CONSIDERED:
- Nature and gravity of accusation
- Antecedents of the accused
- Possibility of fleeing from justice
- Safety of the community / witnesses
- Stage of investigation/trial

LIMITATIONS:
- Section 483(3): If accused of offence punishable with death or life imprisonment and reason to believe guilty — bail conditions are stricter
- Cannot be granted if accused is charged under special laws with reverse-bail presumptions`,
  },
  {
    id: "stat-bnss-479",
    chunkType: "statute",
    docType: null,
    title: "BNSS Section 479 — Bail for Undertrial / First-time Offenders",
    language: "both",
    content: `Section 479, Bharatiya Nagarik Suraksha Sanhita (BNSS), 2023.
[Replaces CrPC Section 436A — with important expansion]

PROVISION: An undertrial who has served half the maximum imprisonment for the offence (or one-third if first-time offender) shall be released on bail.

KEY EXPANSION from CrPC 436A:
- First-time offenders: eligible after serving 1/3rd of maximum sentence (not 1/2)
- Previously 436A required 1/2 for everyone

EXCLUSIONS:
- Offences punishable with death
- Cases where trial cannot be completed due to accused's own conduct

SIGNIFICANCE: Major relief for undertrials; addresses prison overcrowding. Courts must suo motu examine eligibility.`,
  },
  {
    id: "stat-bns-offences-common",
    chunkType: "statute",
    docType: null,
    title: "BNS Common Offence Sections — Quick Reference",
    language: "both",
    content: `Bharatiya Nyaya Sanhita (BNS), 2023 — Common Offence Sections
[Replaces IPC, effective July 1, 2024]

OFFENCES AGAINST PERSON:
- BNS 100: Culpable homicide
- BNS 101: Murder (IPC 302 equivalent) — punishment: death or life imprisonment
- BNS 105: Culpable homicide not amounting to murder (IPC 304)
- BNS 115: Hurt (IPC 323) — punishment: 1 year or Rs. 5000 fine or both
- BNS 117: Grievous hurt (IPC 325) — 7 years
- BNS 118: Voluntarily causing grievous hurt by dangerous weapons (IPC 326)
- BNS 351: Assault or criminal force (IPC 351-352)

OFFENCES AGAINST PROPERTY:
- BNS 303: Theft (IPC 378/379) — up to 3 years
- BNS 304: Theft by clerk / servant (IPC 381) — 7 years
- BNS 308: Extortion (IPC 383) — 3 years
- BNS 310: Dacoity (IPC 391) — rigorous imprisonment for life
- BNS 316: Cheating (IPC 420) — 7 years
- BNS 318: Cheating by personation (IPC 416/419)
- BNS 324: Mischief (IPC 425/426) — up to 3 months
- BNS 326: Mischief causing damage Rs. 20,000+ (IPC 427)

PUBLIC ORDER / OTHERS:
- BNS 131: Culpable homicide by negligence (IPC 304A)
- BNS 281: Obscenity (IPC 292)
- BNS 329: Criminal trespass (IPC 441)
- BNS 333: House breaking (IPC 445)
- BNS 356: Defamation (IPC 499/500)

Note: BNS Section numbers differ from IPC. Always verify current section when drafting.`,
  },
  {
    id: "stat-cpc-order-7-8",
    chunkType: "statute",
    docType: null,
    title: "CPC Order VII & VIII — Plaint and Written Statement",
    language: "both",
    content: `Code of Civil Procedure (CPC), 1908 — still applicable (not replaced by BNS/BNSS).

ORDER VII — PLAINT:
Rule 1: Plaint must contain — parties, facts, cause of action, jurisdiction, valuation, relief claimed
Rule 2: Plaint to show details of property if suit for recovery of immovable property
Rule 11: Court shall reject plaint if: (a) no cause of action, (b) relief under-valued, (c) stamped insufficiently, (d) barred by law
Rule 14: Documents relied upon to be listed and produced

ORDER VIII — WRITTEN STATEMENT:
Rule 1: Defendant shall file written statement within 30 days (extendable to max 90 days by court)
Rule 3: Denial must be specific; evasive denial treated as admission
Rule 5: Specific denial mandatory for every fact not admitted
Rule 6: Defendant may raise set-off or counterclaim

KEY PRINCIPLES:
- Plaint must disclose a cause of action — missing this is fatal
- Written statement must specifically deny; silence = admission
- Limitation: suit must be filed within prescribed period (varies by cause of action)`,
  },
  {
    id: "stat-cpc-order-39",
    chunkType: "statute",
    docType: null,
    title: "CPC Order XXXIX — Temporary Injunctions",
    language: "both",
    content: `Code of Civil Procedure (CPC), 1908 — Order XXXIX: Temporary Injunctions and Interlocutory Orders.

Rule 1: Court may grant temporary injunction to restrain party from: (a) wasting/damaging/alienating property; (b) threatening bodily harm; (c) committing breach of contract
Rule 2: Court may appoint receiver or restrain breach of obligation
Rule 3: Before opposing party heard — injunction only in cases of extreme urgency; notice issued immediately

THREE-PRONGED TEST (settled by Supreme Court):
1. PRIMA FACIE CASE: Applicant must show arguable case; court does not decide merits
2. BALANCE OF CONVENIENCE: Greater harm in refusing vs granting injunction
3. IRREPARABLE LOSS: Monetary compensation insufficient if injunction refused

PROCEDURE:
- Apply along with suit or during pendency
- File affidavit in support
- Court may grant ex parte on urgency — served next day, hearing within 3 days

NOTE: Violation of injunction order = contempt of court.`,
  },
  {
    id: "stat-limitation-common",
    chunkType: "statute",
    docType: null,
    title: "Limitation Act 1963 — Common Periods for Bihar District Courts",
    language: "both",
    content: `Limitation Act, 1963 — Key Limitation Periods (still applicable).

CIVIL SUITS:
- Title / ownership suit: 12 years from when right to sue accrues
- Suit for recovery of money (simple debt): 3 years from when money became due
- Suit on promissory note: 3 years
- Suit for injunction: 3 years from when right to injunction arose
- Execution of decree: 12 years from date of decree (Article 136)
- Suit for specific performance: 3 years from date fixed for performance

CRIMINAL:
- No limitation for serious offences (IPC/BNS)
- Complaint for Magistrate-triable petty offences: 3 years (BNSS 468)

IMPORTANT PRINCIPLES:
- Limitation period starts when cause of action first arises
- Time spent in court proceedings excluded from limitation in certain cases
- Fraud by defendant suspends limitation until fraud discovered
- Legal disability (minority, insanity) suspends limitation
- Condonation of delay: court may condone if sufficient cause shown`,
  },
];

// ── Common clause templates ─────────────────────────────────────────────────

export const CLAUSE_CHUNKS: RagChunk[] = [
  {
    id: "clause-grounds-innocence",
    chunkType: "clause",
    docType: "anticipatory_bail,regular_bail",
    title: "Bail Ground — Innocence / False Implication",
    language: "hi",
    content: `Common bail grounds asserting innocence and false implication:

Hindi (Unicode):
• यह कि आवेदक सर्वथा निर्दोष है तथा कोई अपराध नहीं किया है।
• यह कि आवेदक प्राथमिकी में लगाये गये सारे आरोपों से इनकार करता है।
• यह कि आवेदक को झूठा फँसाया गया है, जबकि आवेदक बिल्कुल ही निर्दोष है।
• यह कि उक्त वाद में आवेदक की कोई संलिप्तता नहीं है।

English:
• That the applicant is completely innocent and has not committed any offence.
• That the applicant denies all allegations made in the FIR.
• That the applicant has been falsely implicated; he is wholly innocent.

USE: Always include in bail applications as foundational grounds.`,
  },
  {
    id: "clause-grounds-no-criminal-history",
    chunkType: "clause",
    docType: "anticipatory_bail,regular_bail",
    title: "Bail Ground — No Prior Criminal History",
    language: "hi",
    content: `Bail ground asserting clean record:

Hindi (Unicode):
• यह कि आवेदक का पूर्व से कोई आपराधिक इतिहास नहीं है।
• यह कि आवेदक कानून में पूर्णतः विश्वास तथा भरोसा रखने वाला व्यक्ति है।
• यह कि आवेदक एक शांतिप्रिय एवं विधि का पालन करने वाला नागरिक है।

English:
• That the applicant has no prior criminal antecedents.
• That the applicant is a law-abiding and peace-loving citizen.

USE: Essential for first-time accused; weaker but still useful for repeat accused.`,
  },
  {
    id: "clause-grounds-permanent-residence",
    chunkType: "clause",
    docType: "anticipatory_bail,regular_bail",
    title: "Bail Ground — Permanent Residence / No Flight Risk",
    language: "hi",
    content: `Bail ground asserting permanent residence and no flight risk:

Hindi (Unicode):
• यह कि आवेदक का अपना घर, परिवार है तथा किसी भी राशि का बंध-पत्र श्रीमान् के न्यायालय में देने को तैयार है।
• यह कि आवेदक स्थायी निवासी है, उसके फरार होने अथवा साक्ष्य से छेड़छाड़ की कोई संभावना नहीं है।
• यह कि आवेदक न्यायालय द्वारा आरोपित समस्त शर्तों का अक्षरशः पालन करेगा।

English:
• That the applicant has his own home and family; is ready to furnish surety bond of any amount.
• That there is no possibility of the applicant absconding or tampering with evidence.
• That the applicant will strictly comply with all conditions imposed by the court.`,
  },
  {
    id: "clause-prayer-anticipatory-bail",
    chunkType: "clause",
    docType: "anticipatory_bail",
    title: "Prayer — Anticipatory Bail",
    language: "hi",
    content: `Standard prayer for anticipatory bail:

Hindi (Unicode):
अतः श्रीमान् से प्रार्थना है कि आवेदक को किसी भी राशि के बंध-पत्र पर अग्रिम जमानत पर मुक्त करने की कृपा की जाये।

English:
It is therefore most respectfully prayed that this Hon'ble Court may be pleased to direct that in the event of arrest, the petitioner be released on bail on such terms and conditions as this Court may deem fit and proper.`,
  },
  {
    id: "clause-prayer-regular-bail",
    chunkType: "clause",
    docType: "regular_bail",
    title: "Prayer — Regular Bail",
    language: "hi",
    content: `Standard prayer for regular bail:

Hindi (Unicode):
अतः श्रीमान् से प्रार्थना है कि आवेदक को किसी भी राशि के बंध-पत्र पर जमानत पर मुक्त करने की कृपा की जाये।

English:
It is therefore most respectfully prayed that this Hon'ble Court may be pleased to release the petitioner on bail on any surety bond.`,
  },
  {
    id: "clause-verification-civil",
    chunkType: "clause",
    docType: "plaint,written_statement",
    title: "Verification — Civil Pleadings (सत्यापन)",
    language: "hi",
    content: `Verification para for civil pleadings (mandatory under Order VI Rule 15 CPC):

Hindi (Unicode):
सत्यापित किया जाता है कि उपर्युक्त की विषय-वस्तु मेरे व्यक्तिगत ज्ञान एवं विश्वास के अनुसार सत्य एवं सही है। आज दिनांक {{date}} को सत्यापित किया गया।

English:
Verified that the contents of the above pleading are true and correct to the best of my knowledge and belief. Verified on this day of [date].

NOTE: Must be signed by party (not advocate). Para-wise verification required in some courts.`,
  },
];

export const ALL_RAG_SEEDS: RagChunk[] = [
  ...TEMPLATE_CHUNKS,
  ...STATUTE_CHUNKS,
  ...CLAUSE_CHUNKS,
];
