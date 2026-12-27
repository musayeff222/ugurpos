process.env.DB_AUTO_MIGRATE = "on";
const { getDb } = await import("../server/db/index.js");
getDb();
console.log("Database preparation complete.");
process.exit(0);
