// Whole trips, several people, every screen checked against figures worked out
// by hand (in the comments), not against the app's own math.
import { expect, test, type Page } from "@playwright/test";
import {
  addExpense,
  addMethod,
  addVirtualMember,
  confirmPayment,
  deleteExpense,
  openEditExpense,
  openAs,
  openNewExpense,
  position,
  setUpGroup,
  sheet,
  startGroup,
  tab,
} from "./helpers";

/** Everyone's position, on everyone's own screen (where they are "You"). */
async function expectPositions(
  screens: Record<string, Page>,
  positions: Record<string, string>,
): Promise<void> {
  for (const [viewer, page] of Object.entries(screens)) {
    await tab(page, "Balances");
    for (const [name, amount] of Object.entries(positions)) {
      await expect(
        position(page, name === viewer ? "You" : name).locator(
          ".position-amount",
        ),
        `${name} on ${viewer}'s screen`,
      ).toHaveText(amount);
    }
  }
}

test("four people, three split modes: the simplified debts settle everyone on every screen", async ({
  page: anna,
}) => {
  const [ben, chloe, deniz] = await startGroup(anna, ["Ben", "Chloe", "Deniz"]);
  const screens = { Anna: anna, Ben: ben, Chloe: chloe, Deniz: deniz };

  // €400 evenly: €100 each.
  await addExpense(anna, { amount: "400", title: "Flat" });

  // €320 in 5 shares of €64, Chloe taking two.
  let form = await openNewExpense(ben);
  await form.getByLabel("Amount").first().fill("320");
  await form.getByLabel("Title").fill("Boat");
  await form.getByRole("button", { name: "Shares", exact: true }).click();
  await form.getByRole("button", { name: "More shares for Chloe" }).click();
  await form.getByRole("button", { name: "Save" }).click();

  // €30 exactly: Anna €10, Deniz €20; Chloe only paid.
  form = await openNewExpense(chloe);
  await form.getByLabel("Amount").first().fill("30");
  await form.getByLabel("Title").fill("Taxi");
  await form.getByRole("checkbox", { name: "Ben" }).click();
  await form.getByRole("checkbox", { name: "Chloe" }).click();
  await form.getByRole("button", { name: "Exact" }).click();
  await form.getByLabel("Amount for Anna").fill("10");
  await form.getByLabel("Amount for Deniz").fill("20");
  await form.getByRole("button", { name: "Save" }).click();

  // Anna   400 - 100 -  64 - 10 = +226
  // Ben    320 - 100 -  64      = +156
  // Chloe   30 - 100 - 128      = -198
  // Deniz      - 100 -  64 - 20 = -184
  await expectPositions(screens, {
    Anna: "+€226.00",
    Ben: "+€156.00",
    Chloe: "-€198.00",
    Deniz: "-€184.00",
  });
  for (const page of Object.values(screens)) {
    await expect(
      page.getByText("3 payments settle the whole group."),
    ).toBeVisible();
  }

  // Deniz owes two people, and pays one of them first.
  await expect(deniz.locator(".hero")).toContainText(
    "2 payments settle you up",
  );
  await deniz
    .locator(".hero")
    .getByRole("button", { name: /Pay Ben.*€156\.00/ })
    .click();
  await confirmPayment(deniz);
  await expectPositions(screens, {
    Anna: "+€226.00",
    Ben: "€0.00",
    Chloe: "-€198.00",
    Deniz: "-€28.00",
  });
  await expect(ben.locator(".hero")).toContainText("You're all square");
  await expect(ben.locator(".hero")).toContainText(
    "The others still have 2 payments to make.",
  );

  // Anna records Chloe's from the receiving end.
  await anna
    .locator(".hero")
    .getByRole("button", { name: /Chloe owes you.*€198\.00/ })
    .click();
  await confirmPayment(anna);
  await expectPositions(screens, {
    Anna: "+€28.00",
    Ben: "€0.00",
    Chloe: "€0.00",
    Deniz: "-€28.00",
  });

  await deniz.getByRole("button", { name: "Pay Anna" }).click();
  await confirmPayment(deniz);
  for (const page of Object.values(screens)) {
    await expect(
      page.getByRole("heading", { name: "All square" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Recorded payments" })
        .getByRole("button"),
    ).toHaveCount(3);
  }
});

test("editing and deleting expenses after a payment reopens only the difference", async ({
  page: anna,
}) => {
  const [ben] = await startGroup(anna, ["Ben"]);
  await addVirtualMember(anna, "Grandma");
  const screens = { Anna: anna, Ben: ben };

  // €90 between three; Ben pays his €30.
  await addExpense(anna, { amount: "90", title: "Dinner" });
  await tab(ben, "Balances");
  await ben.getByRole("button", { name: "Pay Anna" }).click();
  await confirmPayment(ben);
  await expectPositions(screens, {
    Anna: "+€30.00",
    Ben: "€0.00",
    Grandma: "-€30.00",
  });

  // It was €120 (€40 each): Ben has paid €30 of his €40.
  const form = await openEditExpense(ben, "Dinner");
  await form.getByLabel("Amount").first().fill("120");
  await form.getByRole("button", { name: "Save" }).click();
  await expectPositions(screens, {
    Anna: "+€50.00",
    Ben: "-€10.00",
    Grandma: "-€40.00",
  });

  // Never happened: the €30 Ben paid is what's left, owed back to him.
  await deleteExpense(anna, "Dinner");
  await expectPositions(screens, {
    Anna: "-€30.00",
    Ben: "+€30.00",
    Grandma: "€0.00",
  });

  // Anna didn't get that money after all: Ben deletes the payment.
  await ben
    .getByRole("region", { name: "Recorded payments" })
    .getByRole("button")
    .click();
  await sheet(ben).getByRole("button", { name: "Delete payment" }).click();
  await sheet(ben).getByRole("button", { name: "Really delete?" }).click();
  for (const page of [anna, ben]) {
    await expect(
      page.getByRole("heading", { name: "Nothing to settle" }),
    ).toBeVisible();
  }
});

test("yen are split, paid and linked in whole yen", async ({
  page: anna,
  context,
}) => {
  await openAs(anna, "Anna");
  await setUpGroup(anna, "Kyoto", "JPY");
  const ben = await context.newPage();
  await openAs(ben, "Ben");
  await expect(anna.locator(".app-header")).toContainText("2 people");
  await addVirtualMember(anna, "Grandma");
  await addMethod(ben, "PayPal", { "PayPal handle": "benb" });

  await addExpense(ben, { amount: "1,000", title: "Ramen" });
  await tab(anna, "Balances");
  await expect(anna.locator(".hero-amount")).toHaveText(/^¥33[34]$/);
  const yen = (await anna.locator(".hero-amount").innerText()).slice(1);
  await anna.getByRole("button", { name: "Pay Ben" }).click();
  await expect(
    sheet(anna).getByRole("link", { name: /Open PayPal/ }),
  ).toHaveAttribute("href", `https://paypal.me/benb/${yen}JPY`);
  await sheet(anna).getByRole("button", { name: "Mark as paid" }).click();
  await sheet(anna).getByRole("button", { name: "Yes, record it" }).click();

  // Only Grandma still owes, and her part and Anna's make up the difference.
  await tab(ben, "Balances");
  await expect(ben.locator(".hero-amount")).toHaveText(/^¥33[34]$/);
});
