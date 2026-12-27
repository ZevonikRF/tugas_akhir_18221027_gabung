// Pengganti mysql2/promise untuk uji simulasi (ONEKYC_DB_MODULE).
async function call(db, sql, params) {
  const r = await fetch("http://127.0.0.1:7777", { method: "POST", body: JSON.stringify({ db, sql, params }) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error);
  return j.out;
}
module.exports = {
  createConnection: async ({ database }) => ({
    query: async (sql, params) => [await call(database, sql, params), []],
    execute: async (sql, params) => [await call(database, sql, params), []],
    end: async () => {},
  }),
  call,
};
