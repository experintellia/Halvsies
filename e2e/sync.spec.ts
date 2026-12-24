// What one person does while another has something open, isn't there, or
// hasn't heard yet. See helpers.ts for how several people share one chat.
import { expect, test, type Page } from "@playwright/test";
import {
  addExpense,
  addVirtualMember,
  confirmPayment,
  deleteExpense,
  expenseRow,
  flakyConnection,
  joinAs,
  openAs,
  openEditExpense,
  openGroupSettings,
  openNewExpense,
  position,
  sheet,
  setUpGroup,
  startGroup,
  tab,
} from "./helpers";

/** Group settings → Members → remove, both taps, and back to the tabs. */
async function removeMember(page: Page, name: string): Promise<void> {
  await openGroupSettings(page);
  await page.getByRole("button", { name: /^Members/ }).click();
  await sheet(page)
    .getByRole("button", { name: `Remove ${name}` })
    .click();
  await sheet(page)
    .getByRole("button", { name: `Really remove ${name}` })
    .click();
  await expect(
    sheet(page).getByRole("button", { name: `Really remove ${name}` }),
  ).toHaveCount(0);
  await sheet(page).getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
}

test("someone joining later sees the whole ledger, and isn't in the old splits", async ({
  page: anna,
  context,
}) => {
  const [ben] = await startGroup(anna, ["Ben"]);
  await addExpense(anna, { amount: "60", title: "Dinner" });
  await addExpense(ben, { amount: "20", title: "Taxi" });

  const chloe = await joinAs(context, "Chloe");
  await expect(expenseRow(chloe, "Dinner")).toContainText("Your share €0.00");
  await expect(expenseRow(chloe, "Taxi")).toContainText("Ben paid");
  await tab(chloe, "Balances");
  await expect(chloe.locator(".hero")).toContainText("You're all square");
  await expect(position(chloe, "Anna")).toContainText("+€20.00");
  await expect(position(chloe, "Ben")).toContainText("-€20.00");

  // From now on she is in: €30 between three.
  await expect(anna.locator(".app-header")).toContainText("3 people");
  await addExpense(anna, { amount: "30", title: "Museum" });
  for (const [page, name] of [
    [anna, "Chloe"],
    [ben, "Chloe"],
    [chloe, "You"],
  ] as const) {
    await tab(page, "Balances");
    await expect(position(page, name)).toContainText("-€10.00");
  }
});

test("someone who closed the app catches up on adds, edits, deletes and payments", async ({
  page: anna,
  context,
}) => {
  const [ben, chloe] = await startGroup(anna, ["Ben", "Chloe"]);
  await addExpense(anna, { amount: "90", title: "Dinner" });
  await addExpense(anna, { amount: "12", title: "Coffee" });
  await expect(expenseRow(ben, "Coffee")).toBeVisible();
  await ben.close();

  const form = await openEditExpense(anna, "Dinner");
  await form.getByLabel("Amount").first().fill("120");
  await form.getByRole("button", { name: "Save" }).click();
  await deleteExpense(chloe, "Coffee");
  await addExpense(chloe, { amount: "30", title: "Taxi" });
  // €120 by Anna, €30 by Chloe, €50 each: Chloe pays Anna the €20 she owes.
  await tab(chloe, "Balances");
  await chloe.getByRole("button", { name: "Pay Anna" }).click();
  await confirmPayment(chloe);

  const back = await joinAs(context, "Ben");
  await expect(back.locator(".expense-row")).toHaveCount(2);
  await expect(expenseRow(back, "Dinner")).toContainText("€120.00");
  await expect(expenseRow(back, "Taxi")).toContainText("Chloe paid");
  await tab(back, "Balances");
  await expect(back.locator(".hero")).toContainText("You owe Anna");
  await expect(back.locator(".hero-amount")).toHaveText("€50.00");
  await expect(
    back.getByRole("region", { name: "Recorded payments" }),
  ).toContainText("Chloe paid Anna");

  // …and is heard again.
  await back.getByRole("button", { name: "Pay Anna" }).click();
  await confirmPayment(back);
  for (const page of [anna, chloe, back]) {
    await tab(page, "Balances");
    await expect(
      page.getByRole("heading", { name: "All square" }),
    ).toBeVisible();
  }
});

test("two people editing the same expense keep both their changes", async ({
  page: anna,
}) => {
  const [ben] = await startGroup(anna, ["Ben"]);
  await addExpense(anna, { amount: "30", title: "Pizza" });

  const annas = await openEditExpense(anna, "Pizza");
  const bens = await openEditExpense(ben, "Pizza");
  await annas.getByLabel("Title").fill("Pizza night");
  await bens.getByLabel("Amount").first().fill("40");
  await annas.getByRole("button", { name: "Save" }).click();
  await expect(expenseRow(ben, "Pizza night")).toHaveCount(1);
  // Ben's form was open before the new title arrived; he never touched it.
  await bens.getByRole("button", { name: "Save" }).click();

  for (const page of [anna, ben]) {
    await expect(expenseRow(page, "Pizza night")).toContainText("€40.00");
    await expect(page.locator(".expense-row")).toHaveCount(1);
  }

  // The same field: whoever saved last, on both screens.
  const annas2 = await openEditExpense(anna, "Pizza night");
  const bens2 = await openEditExpense(ben, "Pizza night");
  await annas2.getByLabel("Amount").first().fill("50");
  await bens2.getByLabel("Amount").first().fill("60");
  await annas2.getByRole("button", { name: "Save" }).click();
  await expect(expenseRow(ben, "Pizza night")).toContainText("€50.00");
  await bens2.getByRole("button", { name: "Save" }).click();
  for (const page of [anna, ben]) {
    await expect(expenseRow(page, "Pizza night")).toContainText("€60.00");
  }
});

test("an update arriving mid-form keeps the typed text, the caret and the focus", async ({
  page: anna,
  context,
}) => {
  const [ben] = await startGroup(anna, ["Ben"]);
  const form = await openNewExpense(ben);
  const amount = form.getByLabel("Amount").first();
  const title = form.getByLabel("Title");

  // Half an amount: "12," is not yet what the field would format 12 as.
  await amount.pressSequentially("12,");
  await addExpense(anna, { amount: "5", title: "Gum" });
  await expect(expenseRow(ben, "Gum")).toHaveCount(1);
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue("12,");
  // The keyboard, not the locator: the locator would focus the field itself.
  await ben.keyboard.type("5");
  await expect(amount).toHaveValue("12,5");

  // Mid-word in the title, as someone joins and the form grows a row.
  await title.pressSequentially("Dinr");
  await ben.keyboard.press("ArrowLeft");
  await joinAs(context, "Chloe");
  await expect(form.getByRole("checkbox")).toHaveCount(3);
  await expect(title).toBeFocused();
  await ben.keyboard.type("ne");
  await expect(title).toHaveValue("Dinner");

  await form.getByRole("button", { name: "Save" }).click();
  await expect(expenseRow(anna, "Dinner")).toContainText("€12.50");
});

test("an expense deleted by someone else while its details are open", async ({
  page: anna,
}) => {
  const [ben] = await startGroup(anna, ["Ben"]);
  await addExpense(anna, { amount: "30", title: "Pizza" });
  await addExpense(anna, { amount: "10", title: "Beer" });
  await expenseRow(ben, "Pizza").click();
  await expect(sheet(ben)).toContainText("€30.00");

  await deleteExpense(anna, "Pizza");
  await expect(ben.locator(".sheet")).toHaveCount(0);
  await expect(expenseRow(ben, "Pizza")).toHaveCount(0);

  // Nothing left covering the list: the next one opens as usual.
  await expenseRow(ben, "Beer").click();
  await expect(sheet(ben).locator(".sheet-title")).toHaveText("Beer");
});

test("an expense deleted by someone else while its edit form is open stays deleted", async ({
  page: anna,
}) => {
  const [ben] = await startGroup(anna, ["Ben"]);
  await addExpense(anna, { amount: "30", title: "Pizza" });
  const form = await openEditExpense(ben, "Pizza");
  await form.getByLabel("Title").fill("Pizza and beer");

  await deleteExpense(anna, "Pizza");
  await expect(ben.locator(".subpage")).toHaveCount(0);
  for (const page of [anna, ben]) {
    await expect(
      page.getByRole("heading", { name: "No expenses yet" }),
    ).toBeVisible();
  }
  // The next form is a new expense, with nothing left over from that one.
  const next = await openNewExpense(ben);
  await expect(next.getByLabel("Amount").first()).toHaveValue("");
});

test("a pay sheet closed by someone else's change doesn't open again by itself", async ({
  page: anna,
}) => {
  const [ben] = await startGroup(anna, ["Ben"]);
  await addExpense(anna, { amount: "50", title: "Dinner" });
  await tab(ben, "Balances");
  await ben.getByRole("button", { name: "Pay Anna" }).click();
  await expect(sheet(ben)).toContainText("€25.00");

  // Anna records it first, so Ben's sheet closes: nothing left to pay.
  await tab(anna, "Balances");
  await anna.getByRole("button", { name: "Ask Ben to pay" }).click();
  await confirmPayment(anna);
  await expect(ben.getByRole("heading", { name: "All square" })).toBeVisible();
  await expect(ben.locator(".sheet")).toHaveCount(0);

  // The payment's own sheet, on Ben's screen, when she takes it back…
  const payment = (page: Page) =>
    page.getByRole("region", { name: "Recorded payments" }).getByRole("button");
  await payment(ben).click();
  await expect(sheet(ben)).toContainText("You paid Anna");
  await payment(anna).click();
  await sheet(anna).getByRole("button", { name: "Delete payment" }).click();
  await sheet(anna).getByRole("button", { name: "Really delete?" }).click();
  await expect(ben.locator(".hero")).toContainText("You owe Anna");
  await expect(ben.locator(".sheet")).toHaveCount(0);

  // …and when she records it again.
  await anna.getByRole("button", { name: "Ask Ben to pay" }).click();
  await confirmPayment(anna);
  await expect(payment(ben)).toHaveCount(1);
  await expect(ben.locator(".sheet")).toHaveCount(0);
});

test("a deleted expense that comes back doesn't open itself", async ({
  page: anna,
  context,
}) => {
  const [ben, dora] = await startGroup(anna, ["Ben", "Dora"]);
  const chloe = await context.newPage();
  const connection = await flakyConnection(chloe);
  await openAs(chloe, "Chloe");
  await addExpense(anna, { amount: "30", title: "Pizza" });

  await expenseRow(ben, "Pizza").click();
  await expect(sheet(ben)).toBeVisible();
  await openEditExpense(dora, "Pizza");
  const chloes = await openEditExpense(chloe, "Pizza");
  await chloes.getByLabel("Amount").first().fill("36");

  // Chloe hasn't heard that Anna deleted it: her edit brings it back.
  await connection.hold();
  await deleteExpense(anna, "Pizza");
  for (const page of [ben, dora]) {
    await expect(expenseRow(page, "Pizza")).toHaveCount(0);
  }
  await chloes.getByRole("button", { name: "Save" }).click();
  await connection.release();

  for (const page of [anna, ben, dora, chloe]) {
    await expect(expenseRow(page, "Pizza")).toContainText("€36.00");
    await expect(page.locator(".sheet, .subpage")).toHaveCount(0);
  }
});

test("someone removed from the group while a form is open is left out of the expense", async ({
  page: anna,
}) => {
  const [ben] = await startGroup(anna, ["Ben"]);
  await addVirtualMember(anna, "Grandma");
  await expect(ben.locator(".app-header")).toContainText("3 people");

  const form = await openNewExpense(ben);
  await form.getByLabel("Amount").first().fill("90");
  await form.getByLabel("Title").fill("Boat");
  await form.getByRole("button", { name: "Paid by Grandma" }).click();
  await removeMember(anna, "Grandma");

  await expect(form.getByRole("checkbox")).toHaveCount(2);
  await expect(form).toContainText("Split between (2 of 2)");
  await expect(form.getByRole("checkbox", { name: "Anna" })).toContainText(
    "€45.00",
  );
  // She can't have paid either, and only Ben knows who did.
  await expect(form.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(form.locator(".form-status")).toHaveText("Pick who paid");
  await form.getByRole("button", { name: "Paid by Ben" }).click();
  await form.getByRole("button", { name: "Save" }).click();

  await tab(anna, "Balances");
  await expect(anna.locator(".hero")).toContainText("You owe Ben");
  await expect(anna.locator(".hero-amount")).toHaveText("€45.00");
  await expect(
    anna.getByText("1 payment settles the whole group."),
  ).toBeVisible();
});

test("a debt of someone no longer in the group never shows a raw id", async ({
  page: anna,
  context,
}) => {
  await openAs(anna, "Anna");
  await setUpGroup(anna);
  await addVirtualMember(anna, "Grandma");
  const ben = await context.newPage();
  const connection = await flakyConnection(ben);
  await openAs(ben, "Ben");
  await expect(ben.locator(".app-header")).toContainText("3 people");

  // Ben adds an expense with Grandma before hearing that Anna removed her.
  await connection.hold();
  await removeMember(anna, "Grandma");
  await addExpense(ben, { amount: "90", title: "Boat" });
  await connection.release();

  for (const page of [anna, ben]) {
    await tab(page, "Balances");
    await expect(
      page.locator(".row:not(.row-static)", { hasText: "€30.00" }).filter({
        hasText: "Someone",
      }),
    ).toHaveCount(1);
  }
});
