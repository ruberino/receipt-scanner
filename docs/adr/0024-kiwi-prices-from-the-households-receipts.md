# ADR-0024: Kiwi in the price check, priced from the household's receipts

- Status: Accepted
- Date: 2027-01-01
- Amends: ADR-0022

## Context

The price check compares Oda, Meny, Spar and Joker.
The price service cannot price Kiwi (ADR-0022).
A receipt from Kiwi says what was paid there.

## Decision

- Chains priced from receipts are listed in one constant, `RECEIPT_CHAINS`. A receipt belongs to a chain when its store name starts with the chain's name as a word, in any case.
- An item's price in a chain is the unit price of one item line on a `done` receipt: bought at most 120 days before today (Europe/Oslo), not dated in the future, sold by the piece (a whole quantity, unit `stk` or none), with a positive unit price.
- The lines of the item's whole product group count (ADR-0019), except a suppressed variant's.
  An item that is itself a variant takes its own price when it has a usable line in the chain.
  Otherwise, and for a group, the variant the household has bought most often at any store wins, then the latest purchase.
- The price is marked approximate when that product is not the one behind the receipt text the price service matched; without such a match, not the item's own product.
- The unit price is taken as read. A `discount` line does not lower it: nothing in the data links a discount line to the item before it.
- A correction of a line's total replaces the unit price as read: total divided by a whole quantity, otherwise none.
- The chain is one more store in the answer, summed, compared and sorted by the rules of ADR-0022. Its row always says the prices are from the receipts and when they were paid, and each price in `Vare for vare` has its date.
- An item the price service has no match for can still have a receipt price. Goods the service sells by weight have none and stay outside every sum.
- Nothing more is sent to the price service. Without it, or when it fails, the check behaves as in ADR-0022.

## Consequences

- A receipt price can be up to four months old and differ from today's shelf price.
- A chain with prices for at least half as many items as the best store takes part in the comparable sum, which can narrow the items the sum covers.
- An item without a product, or a product never bought per piece in the chain, has no receipt price.
- A line whose unit price was not printed or not read is skipped, so an older purchase can be the one shown.

## Alternatives considered

- Take Kiwi's prices from the price service: rejected — it has only a few.
- Divide the line total by the quantity when the unit price is missing: rejected for now — the total can include a discount, and the coverage is high without it.
- Show the latest purchase whatever the variant: rejected — a rarely bought variant would set the price of the group.
