/** Write a text file into the data folder of a Postgres server, as its superuser. */
export async function putOnServer(query: (sql: string) => Promise<unknown>, name: string, text: string): Promise<void> {
  const rows = text
    .trim()
    .split("\n")
    .map((line) => `('${line}')`);

  await query(`COPY (VALUES ${rows.join(", ")}) TO PROGRAM 'cat > ${name} && chmod 600 ${name}'`);
}
