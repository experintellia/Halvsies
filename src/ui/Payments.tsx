// The recorded payments, under the balances they changed. Tapping one opens
// its details, which is also where it can be deleted: a payment recorded by
// mistake, or twice, otherwise leaves a debt nobody can explain or undo.
import { useLayoutEffect, useState } from "preact/hooks";
import {
  deleteSettlement,
  getMember,
  getSettings,
  listMembers,
  listSettlements,
} from "../state/doc";
import {
  formatMoney,
  type MemberId,
  type Settlement,
  type SettlementId,
} from "../state/model";
import { announce } from "./announce";
import { useDocValue, useSelfId } from "./useDoc";
import { dayHeading } from "./ExpenseList";
import { Avatar } from "./components/Avatar";
import { Icon } from "./components/Icon";
import { Row } from "./components/Row";
import { Sheet } from "./components/Sheet";
import { TapButton } from "./components/TapButton";

/** Newest day first; the id only makes the order the same on every peer. */
const newestFirst = (a: Settlement, b: Settlement): number =>
  a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? 1 : -1;

export function Payments() {
  useDocValue(listMembers); // re-render on a rename
  const payments = useDocValue(listSettlements).sort(newestFirst);
  const currency = useDocValue(getSettings).groupCurrency;
  const self = useSelfId();
  const [openId, setOpenId] = useState<SettlementId | null>(null);
  const [confirming, setConfirming] = useState(false);

  // By id: a payment someone else deletes closes its own sheet.
  const open = payments.find((p) => p.id === openId);
  // For good: the same payment recorded again gets the same id, and must not
  // open the sheet by itself.
  const gone = openId !== null && !open;
  useLayoutEffect(() => {
    if (gone) close();
  }, [gone]);

  const nameOf = (id: MemberId): string => getMember(id)?.name || "Someone";
  const sentence = (p: Settlement): string =>
    `${p.fromId === self ? "You" : nameOf(p.fromId)} paid ${
      p.toId === self ? "you" : nameOf(p.toId)
    }`;
  const usesApp = (id: MemberId): boolean => getMember(id)?.isVirtual === false;
  // The people who could have recorded it (see PayUpSheet), and whoever did.
  const canDelete = (p: Settlement): boolean =>
    [p.fromId, p.toId, p.createdBy].includes(self ?? "") ||
    (!usesApp(p.fromId) && !usesApp(p.toId));

  function close(): void {
    setOpenId(null);
    setConfirming(false);
  }

  // Two taps rather than window.confirm(), as everywhere (see ExpenseForm).
  function remove(p: Settlement): void {
    if (!confirming) {
      setConfirming(true);
      announce("Really delete? Press again to delete.");
      return;
    }
    deleteSettlement(p.id);
    close();
    announce("Payment deleted");
  }

  if (payments.length === 0) return null;

  return (
    <section aria-label="Recorded payments">
      <h2 className="section-label">Recorded payments</h2>
      <div className="list">
        {payments.map((p) => (
          <Row
            key={p.id}
            onActivate={() => {
              setConfirming(false);
              setOpenId(p.id);
            }}
          >
            <Avatar member={{ id: p.fromId, name: nameOf(p.fromId) }} />
            <span className="payment-main">
              <span>{sentence(p)}</span>
              <span className="payment-meta">
                {dayHeading(p.date)}
                {p.method && ` · ${p.method}`}
              </span>
            </span>
            <span className="money row-amount">
              {formatMoney(p.amountCents, currency)}
            </span>
            <span className="chevron">
              <Icon name="chevron-right" size={18} />
            </span>
          </Row>
        ))}
      </div>

      <Sheet
        open={open !== undefined}
        onClose={close}
        title={open ? sentence(open) : ""}
      >
        {open && (
          <>
            <p className="detail-amount money">
              {formatMoney(open.amountCents, currency)}
            </p>
            <p className="detail-sub">
              {dayHeading(open.date)}
              {open.method && ` · ${open.method}`} · recorded by{" "}
              {open.createdBy === self ? "you" : nameOf(open.createdBy)}
            </p>
            {canDelete(open) ? (
              <>
                <p className="field-suffix">
                  Deleting it puts {formatMoney(open.amountCents, currency)}{" "}
                  back on the balances, for everyone in this chat.
                </p>
                <TapButton
                  className="btn btn-danger btn-block"
                  onActivate={() => remove(open)}
                >
                  <Icon name="trash" size={18} />
                  {confirming ? "Really delete?" : "Delete payment"}
                </TapButton>
              </>
            ) : (
              <p className="field-suffix">
                Only {nameOf(open.fromId)} or {nameOf(open.toId)} can delete
                this payment.
              </p>
            )}
          </>
        )}
      </Sheet>
    </section>
  );
}
