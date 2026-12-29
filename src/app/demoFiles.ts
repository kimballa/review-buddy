// Files of the demo repository, before and after the demo PRs.

import { createTwoFilesPatch } from "diff";
import type { ChangedFile } from "../core/github";

const SERVICE_BEFORE = `"""Order operations."""

from decimal import Decimal

from orders.errors import InvalidTransition
from orders.ledger import Ledger
from orders.models import Order
from orders.store import OrderStore, unit_of_work


class OrderService:
    """Creates orders and moves them through their life cycle."""

    def __init__(self, store: OrderStore, ledger: Ledger) -> None:
        self._store = store
        self._ledger = ledger

    def create_order(self, sku: str, quantity: int, price: Decimal) -> Order:
        """Saves a new order."""
        order = Order(sku=sku,quantity=quantity,total=price * quantity)
        self._store.add(order)
        return order

    def approve_order(self, order: Order) -> None:
        """Marks an order as ready to charge."""
        with unit_of_work():
            order.approved = True
            self._store.save(order)

    def cancel_order(self, order: Order) -> None:
        """Cancels an order that has not shipped."""
        with unit_of_work():
          self._store.delete(order)

    def find_order(self, order_id: str) -> Order | None:
        """Returns an order, or None when it does not exist."""
        return self._store.get(order_id)
`;

const SERVICE_AFTER = SERVICE_BEFORE.replace(
  "sku=sku,quantity=quantity,total=price * quantity)",
  'sku=sku, quantity=quantity, total=price * quantity, status="draft")',
)
  .replace("order.approved = True", 'order.status = "approved"')
  .replace(
    "    def cancel_order(",
    `    def charge_order(self, order: Order) -> None:
        """Debits the ledger and marks the order as paid."""
        if order.status != "approved":
            raise InvalidTransition(order.status)
        with unit_of_work():
            self._ledger.debit(order.total)
            order.status = "paid"
            self._store.save(order)

    def cancel_order(`,
  )
  .replace("          self._store.delete(order)", "            self._store.delete(order)");

const DOCS_BEFORE = `# Orders

An order is created, approved, and shipped.
`;

const DOCS_AFTER = `# Orders

An order moves through these states:

| State | Set by | Next |
| --- | --- | --- |
| \`draft\` | \`create_order\` | \`approved\` |
| \`approved\` | \`approve_order\` | \`paid\` |
| \`paid\` | \`charge_order\` | none |

- [x] Backfill existing orders
- [ ] Add a \`refunded\` state

> Charging an order that is not approved raises \`InvalidTransition\`. See [errors](#errors).

## Errors

Each transition checks the order's state in [the service](../src/orders/service.py#L35).
Callers should [handle them](errors.md#retry-or-give-up).
`;

const ERRORS_DOC = `# Errors

\`InvalidTransition\` means that the order cannot move to the requested state. The message names the state
that the order is in.

## Retry or give up

Reload the order first. Retry only if its state has changed.
`;

const MIGRATION = `-- Adds a status to every order.
ALTER TABLE orders
  ADD COLUMN status TEXT;

UPDATE orders
  SET status = CASE WHEN approved THEN 'approved' ELSE 'draft' END;

ALTER TABLE orders
  ALTER COLUMN status SET NOT NULL;

ALTER TABLE orders
  DROP COLUMN approved;

CREATE INDEX orders_status ON orders (status);
`;

/** Texts by path at the PR's base and head; a file missing on one side was added or deleted. */
const FILES: Record<string, { before?: string; after?: string }> = {
  "src/orders/service.py": { before: SERVICE_BEFORE, after: SERVICE_AFTER },
  "db/migrations/0412_order_status.sql": { after: MIGRATION },
  "docs/orders.md": { before: DOCS_BEFORE, after: DOCS_AFTER },
  "docs/errors.md": { before: ERRORS_DOC, after: ERRORS_DOC },
  "scripts/approve_all.py": { before: 'print("Use OrderService.approve_order instead.")\n' },
  "src/orders/errors.py": {
    before: 'class InvalidTransition(Exception):\n    """The order cannot move to that state."""\n',
    after: 'class InvalidTransition(Exception):\n    """The order cannot move to that state."""\n',
  },
};

/** Every demo PR changes the same files. */
export const DEMO_FILES: ChangedFile[] = Object.entries(FILES)
  .filter(([, { before, after }]) => before !== after)
  .map(([path, { before, after }]) => {
    const patch = createTwoFilesPatch(path, path, before ?? "", after ?? "", "", "", { context: 3 });
    return {
      path,
      status: before === undefined ? "added" : after === undefined ? "removed" : "modified",
      patch: patch.slice(patch.indexOf("@@ ")).trimEnd(),
    };
  });

export function demoFilePaths(): string[] {
  return Object.keys(FILES).filter((path) => FILES[path].after !== undefined);
}

export function demoFile(path: string): string {
  const text = FILES[path]?.after;
  if (text === undefined) throw new Error("gh api failed: Not Found (HTTP 404)");
  return text;
}
