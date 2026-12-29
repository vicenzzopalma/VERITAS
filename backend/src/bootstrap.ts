import dotenv from "dotenv";

dotenv.config({
  path: process.env.NODE_ENV === "test" ? ".env.test" : ".env"
});

// Remendo de segurança da whaileys. Roda aqui, antes de qualquer import da biblioteca, porque
// nem toda publicação passa por `npm install`. Se não der para garantir o remendo, lança e o
// backend não sobe. Nos testes só se confere.
if (process.env.NODE_ENV !== "test") {
  // eslint-disable-next-line @typescript-eslint/no-var-requires, global-require
  require("../scripts/remendo-whaileys").aplicar();
}
