# ADR-0026: Receipts can be imported as data

- Status: Accepted
- Date: 2027-01-01

## Context

Some purchases have a digital receipt in a store account.
A script of the household's own, outside this repository, fetches them once a week.
Until now they were written to the database with SQL, which skips matching, warnings and the shopping list link.

## Decision

- `POST /api/receipts/import` takes one receipt as data, behind the same cookie as every other endpoint. The app fetches nothing and schedules nothing.
- The lines, all kinds counted, must add up to the total within 1 øre. The data is not read from a picture, so a difference is a fault in the sender and answers `400`.
- A purchase is already there, and answers `200 { status: 'exists', id }`, when a receipt has the same source and ref, or when a `done` receipt that is not an import has the same date, the same total within 1 øre and the same chain, which is the first word of the normalised store name.
- Two imports with different refs are two purchases, whatever they share.
- The mark of an import is `model = 'import-<source>'` and `raw_response = {"kilde":"<source>","ref":"<ref>"}`, the format of the rows written with SQL, so no migration is needed.
- The receipt is stored `done` and reviewed, then matched like a scanned one. The request waits for the matching.
- The warnings about a reading do not fit exact data. `TOTAL_MISMATCH` counts every line kind of an imported receipt, since an `other` line there is a fee that was paid, and `OLD_DATE` is never set. Both hold when the receipt is edited later. Scanned receipts keep their rules.
- An imported receipt cannot be read again (T57): the scan answers `409` and the page has no `Les på nytt`, also for the rows written with SQL. Its data is exact, so a reading of the image could only make it worse, and would overwrite the ref.

## Consequences

- A sender can send everything it has every week; what is there already is left alone.
- A deleted imported receipt comes back with the next import, since nothing records that it was deleted.
- One photographed receipt answers for every import that looks like it, so the second of two equal purchases on one day is not imported when the first was photographed.
- A photo scanned after the import of the same purchase gets `POSSIBLE_DUPLICATE` only when the store name is the same.
- A wrong line in an imported receipt is corrected by hand; there is no new reading to ask for.

## Alternatives considered

- Keep writing SQL: rejected, because the receipts then get no matching, warnings or list link, and the script depends on the schema.
- A column or table for source and ref: rejected for now, as the two existing columns hold them and one household's receipts are few enough to search.
- Let the app fetch from the store account: rejected, as it would put a login and a scraper into the app.
