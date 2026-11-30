import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { prisma } from "../db.js";

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) {
    throw new Error("Usage: npm run owner:grant -- <existing-account-email>");
  }
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, role: true, disabledAt: true },
  });
  if (!user) throw new Error("Create the account first, then grant owner access.");
  if (user.disabledAt) throw new Error("A suspended account cannot become the Super Owner.");
  const ownerAccount = await prisma.ownerAccount.findUnique({
    where: { id: true },
    select: { userId: true },
  });
  if (ownerAccount?.userId === user.id && user.role === "OWNER") {
    console.log("This account is already the Super Owner.");
    return;
  }
  if (ownerAccount) throw new Error("A Super Owner is already configured; refusing to create another.");
  if (user.role === "OWNER") {
    throw new Error("This account has an inconsistent owner role; review it directly in the database.");
  }

  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    const confirmation = await prompt.question(`Type ${email} to grant it sole Super Owner privileges: `);
    if (confirmation.trim().toLowerCase() !== email) {
      throw new Error("Confirmation did not match; no changes were made.");
    }
  } finally {
    prompt.close();
  }

  await prisma.$transaction(async (transaction) => {
    await transaction.ownerAccount.create({ data: { userId: user.id } });
    await transaction.user.update({ where: { id: user.id }, data: { role: "OWNER" } });
    await transaction.auditLog.create({
      data: {
        actorId: "bootstrap",
        action: "OWNER_BOOTSTRAPPED",
        targetType: "User",
        targetId: user.id,
      },
    });
  });
  console.log(`Super Owner access granted to ${email}.`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
