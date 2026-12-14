-- Step 3: combine quarterly + daily filings, clean them, flag the noise,
-- and write the file the website reads (docs/data/filings.csv).
-- Run from the repo root:  python pipeline/build.py

-- 3a. Read the quarterly tab-separated files (every quarter at once)
CREATE OR REPLACE TABLE q_sub AS SELECT * FROM read_csv('data/raw/*/FORMDSUBMISSION.tsv', delim='\t', header=true, all_varchar=true, quote='');
CREATE OR REPLACE TABLE q_iss AS SELECT * FROM read_csv('data/raw/*/ISSUERS.tsv',         delim='\t', header=true, all_varchar=true, quote='');
CREATE OR REPLACE TABLE q_off AS SELECT * FROM read_csv('data/raw/*/OFFERING.tsv',        delim='\t', header=true, all_varchar=true, quote='');
CREATE OR REPLACE TABLE q_rp  AS SELECT * FROM read_csv('data/raw/*/RELATEDPERSONS.tsv',  delim='\t', header=true, all_varchar=true, quote='');

-- 3b. People named on each filing. contact = the first executive officer (else the first person);
--     people = everyone, executives first: "Name|Role;Name|Role" (up to 12)
CREATE OR REPLACE TABLE q_named AS
SELECT ACCESSIONNUMBER AS accession,
       -- keep the filer's capitalization; just drop placeholder first names like "N/A"
       ltrim(trim(concat_ws(' ', CASE WHEN lower(trim(FIRSTNAME)) IN ('n/a', '-', 'none') THEN NULL ELSE trim(FIRSTNAME) END, trim(LASTNAME))), '- ') AS name,
       coalesce(nullif(left(trim(RELATIONSHIPCLARIFICATION), 60), ''), concat_ws(', ', RELATIONSHIP_1, RELATIONSHIP_2, RELATIONSHIP_3)) AS role,
       row_number() OVER (PARTITION BY ACCESSIONNUMBER
                          ORDER BY (RELATIONSHIP_1 = 'Executive Officer') DESC,
                                   TRY_CAST(RELATEDPERSON_SEQ_KEY AS INT)) AS rn
FROM q_rp
WHERE trim(concat_ws(' ', FIRSTNAME, LASTNAME)) NOT IN ('', 'N/A', 'n/a', '-');

CREATE OR REPLACE TABLE q_contact AS
SELECT accession,
       max(CASE WHEN rn = 1 THEN name || ' (' || left(role, 40) || ')' END) AS contact,
       string_agg(replace(replace(name, '|', '/'), ';', ',') || '|' || replace(replace(role, '|', '/'), ';', ','), ';' ORDER BY rn)
         FILTER (WHERE rn <= 12) AS people
FROM q_named GROUP BY accession;

-- 3c. New (not amended) filings from the quarterly sets, in the same shape as the daily cache
CREATE OR REPLACE TABLE quarterly AS
SELECT s.ACCESSIONNUMBER AS accession,
       strptime(s.FILING_DATE, '%d-%b-%Y')::DATE AS filed,
       ltrim(trim(i.CIK), '0') AS cik,
       i.ENTITYNAME AS company,
       upper(trim(i.CITY)) AS city,
       i.STATEORCOUNTRY AS state,
       i.ENTITYTYPE AS entity_type,
       o.INDUSTRYGROUPTYPE AS industry,
       o.INVESTMENTFUNDTYPE AS fund_type,
       TRY_CAST(o.TOTALOFFERINGAMOUNT AS DOUBLE) AS offering_amt,
       TRY_CAST(o.TOTALAMOUNTSOLD AS DOUBLE) AS amount_sold,
       c.contact,
       c.people,
       TRY_CAST(o.TOTALNUMBERALREADYINVESTED AS INT) AS investors,
       CASE WHEN o.YETTOOCCUR = 'true' THEN 'yet to occur' ELSE o.SALE_DATE END AS first_sale
FROM q_sub s
JOIN q_iss i ON i.ACCESSIONNUMBER = s.ACCESSIONNUMBER AND i.IS_PRIMARYISSUER_FLAG = 'YES'
JOIN q_off o ON o.ACCESSIONNUMBER = s.ACCESSIONNUMBER
LEFT JOIN q_contact c ON c.accession = s.ACCESSIONNUMBER
WHERE s.TESTORLIVE = 'LIVE' AND s.SUBMISSIONTYPE = 'D';

-- 3d. Add the daily filings the quarterly sets don't cover yet
CREATE OR REPLACE TABLE daily AS
SELECT accession, filed::DATE AS filed, cik, company, city, state, entity_type,
       nullif(industry, '') AS industry, nullif(fund_type, '') AS fund_type,
       TRY_CAST(offering_amt AS DOUBLE) AS offering_amt, TRY_CAST(amount_sold AS DOUBLE) AS amount_sold,
       nullif(contact, '') AS contact, nullif(people, '') AS people,
       TRY_CAST(investors AS INT) AS investors, nullif(first_sale, '') AS first_sale
FROM read_csv('data/daily/filings.csv', header=true, all_varchar=true, union_by_name=true);

CREATE OR REPLACE TABLE all_new AS
SELECT * FROM quarterly
UNION ALL
SELECT * FROM daily WHERE accession NOT IN (SELECT accession FROM quarterly);

-- 3e-1. Every new Form D we know of since 2019, for "raised before" and history
CREATE OR REPLACE TABLE hist AS
SELECT cik, filed::DATE AS filed, accession, TRY_CAST(amount_sold AS DOUBLE) AS amount_sold
FROM read_csv('data/history/filings.csv', header=true, all_varchar=true)
UNION
SELECT cik, filed, accession, amount_sold FROM daily;

-- Roman numerals for fund numbers ("Fund IV" -> 4)
CREATE OR REPLACE MACRO roman(r) AS list_position(
  ['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII','XIII','XIV','XV',
   'XVI','XVII','XVIII','XIX','XX','XXI','XXII','XXIII','XXIV','XXV'], r);

-- Form D's industry box is coarse and ~20% of companies pick "Other". Company names fill some of the gap:
-- space and defense names get their own sector (from any tech/manufacturing/other box), and "Other"
-- companies with an obvious health, tech or energy name move to that sector.
CREATE OR REPLACE MACRO aero_name(n) AS regexp_matches(n, '(?i)(\bspace\b|aerospace|\bdefen[cs]e|orbital|satellite|launch systems|hypersonic|\bdrones?\b|missile|\bavionics)');
CREATE OR REPLACE MACRO health_name(n) AS regexp_matches(n, '(?i)(therapeutic|bioscience|\bbio|pharma|medical|\bhealth|clinic|surgical|genomic|diagnostic|\bdental|oncology|vaccine)');
CREATE OR REPLACE MACRO agri_name(n) AS regexp_matches(n, '(?i)(agricultur|\bagri|\bag ?tech|\bfarms?\b|farming|\bcrops?\b|agronom|\bdairy\b|livestock|orchard)');
CREATE OR REPLACE MACRO name_sector(n) AS CASE
  WHEN health_name(n) THEN 'Health care'
  WHEN agri_name(n) THEN 'Agriculture'
  WHEN regexp_matches(n, '(?i)(\bai\b|\.ai\b|robotic|software|\bcloud|cyber|quantum|semiconductor|technolog|\blabs?\b|\bdata\b|computing|\bchips?\b)') THEN 'Technology'
  WHEN regexp_matches(n, '(?i)(solar|energy|\bpower\b|batter(y|ies)|nuclear|fusion|hydrogen|uranium|lithium|\bmining|minerals?\b|copper|\bgold\b|geothermal)') THEN 'Energy'
  END;

-- Energy is two very different job markets: oil, gas and mining vs clean power, storage, nuclear and climate tech
CREATE OR REPLACE MACRO extractive(n, ind) AS coalesce(ind, '') IN ('Oil and Gas', 'Coal Mining') OR regexp_matches(n,
  '(?i)(\boil\b|petroleum|natural resources|\bgas\b|drilling|royalt|\bmining|\bminerals?\b|\bmetals?\b|\bgold\b|silver|copper|uranium|lithium|\bresources\b|exploration|\bcoal\b)');
-- Hand-checked sectors for well-known companies the rules get wrong (Saronic files as "Other Technology").
-- One row per company: cik, company, sector, why. Add to it when a reader spots a misfile.
CREATE OR REPLACE TABLE sector_fix AS SELECT cik, sector FROM read_csv('data/sector_overrides.csv', header=true, all_varchar=true);

-- 3e. Keep the last 12 months and add the columns the site uses
CREATE OR REPLACE TABLE site AS
WITH win AS (
  SELECT * FROM all_new WHERE filed > (SELECT max(filed) FROM all_new) - INTERVAL 365 DAY
),
labeled AS (
  SELECT *,
    CASE WHEN industry = 'Pooled Investment Fund' THEN 'Fund' ELSE 'Company' END AS kind,
    coalesce((SELECT s.sector FROM sector_fix s WHERE s.cik = win.cik), CASE
      WHEN industry = 'Pooled Investment Fund' THEN 'Investment fund'
      WHEN coalesce(industry, 'Other') IN ('Other','Computers','Telecommunications','Other Technology','Manufacturing','Airlines and Airports') AND aero_name(company)
        THEN 'Aerospace & defense'
      WHEN industry IN ('Commercial Banking','Insurance','Investing','Investment Banking','Other Banking and Financial Services') THEN 'Financial services'
      WHEN industry IN ('Coal Mining','Electric Utilities','Energy Conservation','Environmental Services','Oil and Gas','Other Energy') THEN 'Energy'
      WHEN industry IN ('Biotechnology','Health Insurance','Hospitals and Physicians','Pharmaceuticals','Other Health Care') THEN 'Health care'
      WHEN industry IN ('Commercial','Construction','REITS and Finance','Residential','Other Real Estate') THEN 'Real estate'
      -- Health and farm companies often tick a technology box (Rgenta Therapeutics, Twin Health, Barn Owl Precision
      -- Agriculture all filed "Other Technology"): a clear health or farm name wins over the box
      WHEN industry IN ('Computers','Telecommunications','Other Technology') AND health_name(company) THEN 'Health care'
      WHEN industry IN ('Computers','Telecommunications','Other Technology') AND agri_name(company) THEN 'Agriculture'
      WHEN industry IN ('Computers','Telecommunications','Other Technology') THEN 'Technology'
      WHEN industry IN ('Airlines and Airports','Lodging and Conventions','Tourism and Travel Services','Other Travel') THEN 'Travel'
      WHEN industry IN ('Retailing','Restaurants') THEN 'Retail & restaurants'
      WHEN industry IN ('Agriculture','Business Services','Manufacturing') THEN industry
      ELSE coalesce(name_sector(company), 'Other') END) AS sector0,
    count(*) OVER (PARTITION BY cik) AS n_filings
  FROM win
),
keyed AS (
  -- A fund family's key: the name without legal suffixes or parallel-vehicle markers,
  -- so "Acme Fund IV, L.P.", "Acme Fund IV-A, L.P." and "Acme Fund IV (Offshore) Ltd" share one key
  SELECT * EXCLUDE (sector0),
    CASE WHEN sector0 = 'Energy' THEN CASE WHEN extractive(company, industry) THEN 'Oil, gas & mining' ELSE 'Energy & climate' END
         ELSE sector0 END AS sector,
    CASE WHEN kind = 'Fund' THEN
      trim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(upper(company),
        '\([^)]*\)', ' ', 'g'),                                   -- drop "(US)", "(Offshore)", "(Lux Feeder)"
        '[,.]', ' ', 'g'),
        '\b(SICAV-RAIF|SICAV|RAIF|L\s?P|LLC|L\s?L\s?C|LTD|LIMITED|INC|SCSP|SCS|SCA|S C A|SLP|ILP|ELP|SPC|PLC)\b', ' ', 'g'),
        '\b(PARALLEL|OFFSHORE|ONSHORE|FEEDER|NON-?US|CAYMAN|INTERNATIONAL|INSTITUTIONAL|EXECUTIVE|AIV|BLOCKER|EMPLOYEE|QP|LUX)\b', ' ', 'g'),
        -- "IV-A", "IV B", "V - BL", "III AI" -> "IV"/"V"/"III"; "III Fund" (left over from "III Parallel Fund") -> "III"
        '(\b[IVX]+|\b\d{1,2})\s*(-\s*[A-Z]{1,2}(-[IVX]+)?|\s[A-Z]|\s(AI|TE|EF|ER|FF|PV|BL|ND|OV|IS|VC|PE)|\sFUND)\s*$', '\1'),
        '[\s-]+', ' ', 'g'))
    END AS fund_key
  FROM labeled
),
labeled2 AS (
  SELECT * EXCLUDE (fund_key), fund_key,
    CASE WHEN kind = 'Fund' THEN coalesce(
      roman(regexp_extract(fund_key, '\b([IVX]+)$', 1)),
      -- digits only after the word FUND and up to 20 ("Fund 3"); "Capital Partners 99" is a deal series, not a 99th fund
      CASE WHEN TRY_CAST(regexp_extract(fund_key, '\bFUND (\d{1,2})$', 1) AS INT) <= 20
           THEN TRY_CAST(regexp_extract(fund_key, '\bFUND (\d{1,2})$', 1) AS INT) END) END AS fund_no
  FROM keyed
),
labeled3 AS (
  -- A "family" that filed 3+ different fund numbers in one year is a deal-by-deal series
  -- (e.g. "House Fund Breakout XVII, XVIII..."), not a firm raising its 18th fund
  SELECT *, count(DISTINCT fund_no) OVER (PARTITION BY regexp_replace(fund_key, '\s*\b([IVX]+|FUND \d{1,2})$', '')) >= 3 AS deal_series
  FROM labeled2
)
SELECT strftime(filed, '%Y-%m-%d') AS filed, company, city, state, kind,
       CASE entity_type WHEN 'Corporation' THEN 'Corp' WHEN 'Limited Liability Company' THEN 'LLC'
                        WHEN 'Limited Partnership' THEN 'LP' ELSE 'Other' END AS entity,
       sector, coalesce(industry, 'Not given') AS industry, fund_type,
       amount_sold::BIGINT AS amount_sold, offering_amt::BIGINT AS offering_amt,
       cik, accession, contact, people, investors, first_sale, n_filings,
       fund_key, CASE WHEN NOT deal_series THEN fund_no END AS fund_no,
       -- Earlier raises (new Form Ds at least 60 days before this one), newest first: date|amount|accession;...
       (SELECT count(*) FROM hist h WHERE h.cik = labeled.cik AND h.filed < labeled.filed - INTERVAL 60 DAY) AS past_raises,
       (SELECT string_agg(strftime(h.filed, '%Y-%m-%d') || '|' || coalesce(h.amount_sold::BIGINT::VARCHAR, '') || '|' || h.accession, ';' ORDER BY h.filed DESC)
          FROM hist h WHERE h.cik = labeled.cik AND h.accession <> labeled.accession AND kind = 'Company') AS history,
       -- Everything this company has reported selling on new Form Ds since 2019, this filing included
       CASE WHEN kind = 'Company' THEN (SELECT sum(h.amount_sold)::BIGINT FROM hist h WHERE h.cik = labeled.cik AND h.filed <= labeled.filed) END AS total_raised,
       -- Why a filing is probably not a place that's hiring (empty = looks real)
       CASE
         WHEN kind = 'Fund' AND deal_series THEN 'Deal-by-deal series'
         WHEN kind = 'Fund' AND regexp_matches(company, '(?i)(\ba series of\b|\bseries\b|\bspv\b|co-?invest|\bemployee\b|\bspc\b|\bucits\b)')
           THEN 'SPV or series vehicle'
         WHEN kind = 'Fund' AND regexp_matches(company, '(?i)(\bfeeder\b|\boffshore\b|\bparallel\b|\bblocker\b|\baiv\b|\bnon-?us\b|\bonshore\b|\bscsp\b|\(\w\),? l\.?p|\b[ivx]+-[a-z]\b)')
           THEN 'Parallel vehicle'
         WHEN kind = 'Company' AND regexp_matches(company, '(?i)(\ba series of\b|\bseries [0-9a-z-]+\b|\bspv\b)')
           THEN 'Series or SPV vehicle'
         -- Buyout and holding vehicles ("Acme Acquisitions", "Labels Buyer LLC", "XYZ Bidco") are deals, not employers
         WHEN kind = 'Company' AND regexp_matches(company, '(?i)(\bacquisitions?\b|\bbuyer\b|\bpurchaser\b|\bbidco\b|\btopco\b|\bholdco\b|\bmidco\b|merger sub|co-?invest)')
           THEN 'Buyout or holding vehicle'
         WHEN kind = 'Company' AND regexp_matches(company, '(?i)(insurance|assurance|bancorp|\bbank\b|finance corp|funding (llc|corp|inc)|capital trust|\breit\b)')
           THEN 'Financial vehicle'
         WHEN kind = 'Company' AND n_filings >= 10 THEN 'Repeat filer (' || n_filings || ' filings)'
         WHEN kind = 'Company' AND industry IN ('Investment Banking','Insurance','Commercial Banking','REITS and Finance','Investing')
           THEN 'Financial vehicle'
         WHEN kind = 'Company' AND sector = 'Real estate' AND entity_type <> 'Corporation' THEN 'Real estate LLC/LP'
         WHEN kind = 'Company' AND coalesce(amount_sold, 0) = 0 THEN 'Nothing sold yet'
         ELSE '' END AS flag
FROM labeled3 labeled
ORDER BY filed DESC, accession;

COPY site TO 'docs/data/filings.csv' (HEADER);
