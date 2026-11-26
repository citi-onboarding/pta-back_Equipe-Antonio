import { Role } from "../src/shared/database/generated/enums.js";

export const seedUsers = [
  {
    email: "vendedor.teste@distrilux.com",
    role: Role.SELLER,
    sellerCode: "Juliana Freitas",
  },
  {
    email: "gerente.teste@distrilux.com",
    role: Role.MANAGER,
    sellerCode: null,
  },
  {
    email: "financeiro.teste@distrilux.com",
    role: Role.FINANCE,
    sellerCode: null,
  },
  {
    email: "admin.teste@distrilux.com",
    role: Role.ADMIN,
    sellerCode: null,
  },
];
