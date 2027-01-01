# ADR-0025: A new product joins an existing group when that is clearly right

- Status: Accepted
- Date: 2027-01-01
- Supersedes in part: ADR-0019 (grouping is no longer only a user action)

## Context

A receipt line with an unknown text often creates a new product, such as another flavour of a yoghurt the household already has a group for.
The new product has no group, so the suggestions (ADR-0008) get a stray line until somebody moves it on the product page.

## Decision

- When matching (ADR-0004) creates a product, and only then, `buildGroupFinder` (`src/server/domain/autoGroup.ts`) may give it the `parent_id` of an existing group, in the same transaction.
- The finder is deterministic: no model call and no prompt change.
  Names are normalised as for identity, and sizes, numbers, units and filler words are dropped.
  A name is compared by its words, the endings of compounds that are words in some group, and letter trigrams, each weighted by how few groups share it, with the first word weighted up.
  Brands and flavours found in many groups therefore count for little without a list of them.
- A group exists when an unsuppressed parent without a parent of its own has at least one unsuppressed variant, and only a group in the new product's category counts.
- The five nearest names vote.
  The winner must hold a name with similarity at least 0.55 that is at least 0.25 ahead of every name outside the group.
  Otherwise the product stays ungrouped.
- Likeness alone is not enough, because a brand or a qualifier that only one group has looks decisive.
  The new name must also share the kind of thing, which is the last word of the group's name.
  It has to be a whole word of the new name, or a compound ending of at least four letters that the two have in common, so a short kind is never found inside a longer word.
- A finder that throws is logged as an error and leaves the product ungrouped; the receipt is matched as usual.
- The finder never creates a group and never changes an existing product, so a product a person removes from a group stays removed.
- Each assignment is logged with ids only.

## Measurement

`npm run eval:grouping -- <database>` (`eval/grouping.ts`) does leave-one-out on the products in a database and prints counts only.
Each variant is hidden and asked for its group; each ungrouped product is asked too, and any answer for one counts as a fault.
Both are split by product id: even ids are the tuning half, odd ids the holdout.
The similarity, the thresholds and the kind rule were chosen on the tuning half.
On a copy of the household's catalogue (about 1,100 products, 180 groups):

| Half | Right | Wrong | Unsure | Ungrouped assigned | Right of all assigned |
| --- | --- | --- | --- | --- | --- |
| Tuning | 139 | 1 | 230 | 1 of 75 | 98.6 % |
| Holdout | 142 | 3 | 232 | 0 of 71 | 97.9 % |

The holdout covers 38 % of the variants.
Without the kind rule it covered 54 % at 98.1 %, but put a product in the group that merely shared its brand or qualifier.
Letting two shared words stand in for the kind covered 47 %, but a brand of two words passed it.
Several kinds of similarity were compared before the final one was fixed, some with the holdout in view, so expect slightly worse than the table on new names.
Building the finder takes about 30 ms and a lookup under 1 ms.
A change to the comparison, a rule or a threshold is measured the same way before it ships.

## Consequences

- Somewhat over a third of new variants need no handling.
- A variant named by brand or flavour alone, such as a new beer in a group called by its kind, usually stays ungrouped.
- A different product whose name holds the group's kind word, such as a plant drink called milk, can still land in that group.
- A kind of three letters or fewer is not seen inside a compound, so a new compound of it stays ungrouped.
- A wrong assignment is visible on the product page as `Variant av …` and undone with `Fjern fra gruppen`.
- A household with few groups gets fewer assignments, because a word is rare only compared with many groups.
- The category comes from the matching model, so a new product it places in another category than the group's stays ungrouped.

## Alternatives considered

- Asking the matching model for the group: rejected, as it means a prompt change, a longer request and an answer that differs from day to day.
- The prefix rule behind `group-candidates` (first two words): rejected, as it misses compounds and names that start with the brand.
- A lower threshold for more coverage: rejected, as a wrong group changes what the household is asked to buy.
